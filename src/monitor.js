'use strict';
// Supervision en temps réel : processeur, mémoire, carte graphique, processus d'Ollama.
// Tout ce qui n'est pas disponible sur la machine est renvoyé à null (l'interface affiche « — »).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const hardware = require('./hardware');

const GIB = hardware.GIB;

function cpuTimes() {
  let idle = 0;
  let total = 0;
  for (const cpu of os.cpus()) {
    for (const value of Object.values(cpu.times)) total += value;
    idle += cpu.times.idle;
  }
  return { idle, total };
}

function parseEtime(text) {
  // [[jj-]hh:]mm:ss
  const m = /^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/.exec(text.trim());
  if (!m) return null;
  return ((+m[1] || 0) * 24 + (+m[2] || 0)) * 3600 + (+m[3]) * 60 + (+m[4]);
}

/** Vrai si le nom du programme (sans dossier ni .exe) commence par l'un des noms donnés. */
function matches(program, names) {
  const base = path.basename(program || '').toLowerCase().replace(/\.exe$/, '');
  return names.some((name) => base.startsWith(name));
}

class Monitor {
  constructor() {
    this.cpuPrev = cpuTimes();
    this.procPrev = new Map();
    this.nvidia = undefined; // chemin de nvidia-smi, null si absent
  }

  cpuPercent() {
    const now = cpuTimes();
    const total = now.total - this.cpuPrev.total;
    const idle = now.idle - this.cpuPrev.idle;
    this.cpuPrev = now;
    return total > 0 ? Math.max(0, Math.min(100, Math.round(100 * (1 - idle / total)))) : 0;
  }

  async gpu() {
    if (this.nvidia === undefined) this.nvidia = await hardware.nvidiaPath();
    if (this.nvidia) {
      const out = await hardware.run(this.nvidia, [
        '--query-gpu=utilization.gpu,memory.used,memory.total,temperature.gpu', '--format=csv,noheader,nounits'], 4000);
      const rows = out.split('\n').map((line) => line.split(',').map((v) => parseFloat(v))).filter((r) => r.length >= 3 && r.every((v) => Number.isFinite(v) || true));
      if (rows.length && Number.isFinite(rows[0][0])) {
        return {
          util: Math.max(...rows.map((r) => r[0] || 0)),
          vram_used_gb: rows.reduce((s, r) => s + (r[1] || 0), 0) / 1024,
          vram_total_gb: rows.reduce((s, r) => s + (r[2] || 0), 0) / 1024,
          temp: Number.isFinite(rows[0][3]) ? Math.max(...rows.map((r) => r[3] || 0)) : null,
        };
      }
    }
    if (process.platform === 'linux') return this.amdGpu();
    return null;
  }

  amdGpu() {
    let cards = [];
    try {
      cards = fs.readdirSync('/sys/class/drm').filter((n) => /^card\d+$/.test(n));
    } catch { return null; }
    for (const card of cards) {
      const device = path.join('/sys/class/drm', card, 'device');
      if (hardware.readText(path.join(device, 'vendor')).trim() !== '0x1002') continue;
      const busy = parseInt(hardware.readText(path.join(device, 'gpu_busy_percent')), 10);
      const used = parseInt(hardware.readText(path.join(device, 'mem_info_vram_used')), 10);
      const total = parseInt(hardware.readText(path.join(device, 'mem_info_vram_total')), 10);
      let temp = null;
      try {
        const hwmon = fs.readdirSync(path.join(device, 'hwmon'))[0];
        const raw = parseInt(hardware.readText(path.join(device, 'hwmon', hwmon, 'temp1_input')), 10);
        if (Number.isFinite(raw)) temp = Math.round(raw / 1000);
      } catch { /* pas de capteur */ }
      return {
        util: Number.isFinite(busy) ? busy : null,
        vram_used_gb: Number.isFinite(used) ? used / GIB : null,
        vram_total_gb: Number.isFinite(total) ? total / GIB : null,
        temp,
      };
    }
    return null;
  }

  /** Un échantillon (appelé une fois par seconde par la page « Ma machine »). */
  async sample() {
    const [total, available] = await hardware.memoryInfo();
    return {
      time: Date.now(),
      cpu: this.cpuPercent(),
      ram_used_gb: Math.max(0, total - available),
      ram_total_gb: total,
      gpu: await this.gpu(),
    };
  }

  /** Processus du moteur : `names` est une liste de débuts de noms (constantes d'ELY, jamais saisies par l'utilisateur). */
  async processes(names = ['ollama']) {
    let list = [];
    try {
      if (process.platform === 'linux') list = this.linuxProcesses(names);
      else if (process.platform === 'win32') list = await this.windowsProcesses(names);
      else list = await this.unixProcesses(names);
    } catch {
      list = [];
    }
    return list;
  }

  label(args) {
    const base = path.basename(args[0] || '').replace(/\.exe$/i, '');
    if (args.includes('runner')) return base + ' runner';
    if (args.includes('serve')) return base + ' serve';
    return base || 'ollama';
  }

  cpuDelta(pid, seconds, now) {
    const before = this.procPrev.get(pid);
    this.procPrev.set(pid, { seconds, now });
    if (!before || now <= before.now) return 0;
    return Math.max(0, Math.min(100 * os.cpus().length, (100 * (seconds - before.seconds)) / ((now - before.now) / 1000)));
  }

  linuxProcesses(names) {
    const out = [];
    const now = Date.now();
    const seen = new Set();
    for (const entry of fs.readdirSync('/proc')) {
      if (!/^\d+$/.test(entry)) continue;
      let args;
      try {
        args = fs.readFileSync(`/proc/${entry}/cmdline`, 'utf8').split('\0').filter(Boolean);
      } catch { continue; }
      if (!args.length || !matches(args[0], names)) continue;
      try {
        const stat = fs.readFileSync(`/proc/${entry}/stat`, 'utf8');
        const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' '); // fields[0] = état (champ 3)
        const ticks = (+fields[11]) + (+fields[12]);                      // utime + stime (champs 14 et 15)
        const start = +fields[19];                                        // starttime (champ 22)
        const rssPages = +fields[21];                                     // rss (champ 24)
        const pid = +entry;
        seen.add(pid);
        out.push({
          pid, name: this.label(args),
          cpu: this.cpuDelta(pid, ticks / 100, now),
          mem_mb: (rssPages * 4096) / 1048576,
          uptime_s: Math.max(0, os.uptime() - start / 100),
        });
      } catch { /* processus terminé entre-temps */ }
    }
    for (const pid of this.procPrev.keys()) if (!seen.has(pid)) this.procPrev.delete(pid);
    return out;
  }

  async unixProcesses(names) {
    const text = await hardware.run('ps', ['-axo', 'pid=,pcpu=,rss=,etime=,args=']);
    const out = [];
    for (const line of text.split('\n')) {
      const m = /^\s*(\d+)\s+([\d.,]+)\s+(\d+)\s+(\S+)\s+(.*)$/.exec(line);
      if (!m) continue;
      const args = m[5].split(' ');
      if (!matches(args[0], names)) continue;
      out.push({ pid: +m[1], name: this.label(args), cpu: parseFloat(m[2].replace(',', '.')) || 0, mem_mb: (+m[3]) / 1024, uptime_s: parseEtime(m[4]) });
    }
    return out;
  }

  async windowsProcesses(names) {
    const list = names.filter((n) => /^[a-z0-9 -]+$/.test(n)).map((n) => `'${n}*'`).join(',');
    const script = `Get-Process -Name ${list} -ErrorAction SilentlyContinue | ForEach-Object { [pscustomobject]@{ ` +
      `pid = $_.Id; name = $_.ProcessName; cpu = $_.CPU; mem = $_.WorkingSet64; start = $_.StartTime.ToUniversalTime().ToString('o') } } | ConvertTo-Json -Compress`;
    const raw = await hardware.powershell(script, 8000);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    const now = Date.now();
    return (Array.isArray(parsed) ? parsed : [parsed]).map((p) => ({
      pid: p.pid, name: p.name, cpu: this.cpuDelta(p.pid, Number(p.cpu) || 0, now),
      mem_mb: (Number(p.mem) || 0) / 1048576, uptime_s: Math.max(0, (now - Date.parse(p.start)) / 1000),
    }));
  }
}

module.exports = { Monitor, parseEtime };
