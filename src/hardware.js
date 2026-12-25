'use strict';
// Détection du matériel sous Windows, macOS et Linux (Node seul, aucune dépendance).
const { execFile } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const GIB = 1024 ** 3;
const round1 = (x) => Math.round(x * 10) / 10;

function run(cmd, args, timeout = 15000) {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout, windowsHide: true, encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 },
        (error, stdout) => resolve(error ? '' : String(stdout).trim()));
    } catch {
      resolve('');
    }
  });
}

function powershell(script, timeout = 20000) {
  return run('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], timeout);
}

function osName() {
  return { win32: 'Windows', darwin: 'macOS' }[process.platform] || 'Linux';
}

function readText(file) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch {
    return '';
  }
}

// ---------------------------------------------------------------- système
async function osPretty() {
  if (process.platform === 'linux') {
    const line = readText('/etc/os-release').split('\n').find((l) => l.startsWith('PRETTY_NAME='));
    if (line) return line.slice(12).replace(/^"|"$/g, '');
    return 'Linux ' + os.release();
  }
  if (process.platform === 'darwin') {
    const version = await run('sw_vers', ['-productVersion']);
    return version ? 'macOS ' + version : 'macOS';
  }
  return typeof os.version === 'function' ? os.version() : 'Windows ' + os.release();
}

// ---------------------------------------------------------------- processeur
async function cpuInfo() {
  const cpus = os.cpus() || [];
  const threads = (typeof os.availableParallelism === 'function' ? os.availableParallelism() : cpus.length) || 1;
  let name = (cpus[0] && cpus[0].model || '').trim();
  let physical = 0;
  if (process.platform === 'linux') {
    const cores = new Set();
    let physId = '0';
    for (const line of readText('/proc/cpuinfo').split('\n')) {
      const index = line.indexOf(':');
      if (index < 0) continue;
      const key = line.slice(0, index).trim();
      const value = line.slice(index + 1).trim();
      if (key === 'model name' && !name) name = value;
      else if (key === 'physical id') physId = value;
      else if (key === 'core id') cores.add(physId + '/' + value);
    }
    physical = cores.size;
  } else if (process.platform === 'darwin') {
    name = (await run('sysctl', ['-n', 'machdep.cpu.brand_string'])) || name;
    physical = parseInt(await run('sysctl', ['-n', 'hw.physicalcpu']), 10) || 0;
  } else if (process.platform === 'win32') {
    const out = await powershell('(Get-CimInstance Win32_Processor | Measure-Object NumberOfCores -Sum).Sum');
    physical = /^\d+$/.test(out) ? parseInt(out, 10) : 0;
  }
  return { name: name || os.arch(), cores: physical || Math.max(1, Math.floor(threads / 2)), threads };
}

// ---------------------------------------------------------------- mémoire vive
async function memoryInfo() {
  let total = os.totalmem();
  let available = os.freemem();
  if (process.platform === 'linux') {
    const values = {};
    for (const line of readText('/proc/meminfo').split('\n')) {
      const m = /^(\w+):\s+(\d+)/.exec(line);
      if (m) values[m[1]] = parseInt(m[2], 10) * 1024;
    }
    if (values.MemTotal) total = values.MemTotal;
    if (values.MemAvailable) available = values.MemAvailable;
  } else if (process.platform === 'darwin') {
    let page = 4096;
    let free = 0;
    for (const line of (await run('vm_stat', [])).split('\n')) {
      if (line.includes('page size of')) page = parseInt(line.split('page size of')[1], 10) || page;
      else if (/^Pages (free|inactive|speculative)/.test(line)) free += parseInt(line.split(':')[1], 10) || 0;
    }
    if (free) available = free * page;
  }
  return [total / GIB, available / GIB];
}

// ---------------------------------------------------------------- cartes graphiques
async function nvidiaPath() {
  const candidates = [];
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (dir) candidates.push(path.join(dir, process.platform === 'win32' ? 'nvidia-smi.exe' : 'nvidia-smi'));
  }
  if (process.platform === 'win32') {
    candidates.push(path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'nvidia-smi.exe'));
    candidates.push('C:\\Program Files\\NVIDIA Corporation\\NVSMI\\nvidia-smi.exe');
  }
  return candidates.find((file) => {
    try {
      return fs.statSync(file).isFile();
    } catch {
      return false;
    }
  }) || null;
}

async function nvidiaGpus() {
  const exe = await nvidiaPath();
  if (!exe) return [];
  const gpus = [];
  const out = await run(exe, ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
  for (const line of out.split('\n')) {
    const cut = line.lastIndexOf(',');
    if (cut < 0) continue;
    const mib = parseFloat(line.slice(cut + 1));
    if (!Number.isFinite(mib)) continue;
    gpus.push({ name: line.slice(0, cut).trim(), vendor: 'nvidia', vram_gb: mib / 1024 });
  }
  return gpus;
}

function linuxDrmGpus(skipNvidia) {
  const gpus = [];
  let cards = [];
  try {
    cards = fs.readdirSync('/sys/class/drm').filter((n) => /^card\d+$/.test(n)).sort();
  } catch { /* pas de /sys/class/drm */ }
  for (const card of cards) {
    const device = path.join('/sys/class/drm', card, 'device');
    const vendor = readText(path.join(device, 'vendor')).trim();
    if (vendor === '0x1002') {
      const vram = parseInt(readText(path.join(device, 'mem_info_vram_total')), 10);
      gpus.push({ name: 'Carte graphique AMD', vendor: 'amd', vram_gb: Number.isFinite(vram) ? vram / GIB : 0 });
    } else if (vendor === '0x8086') {
      gpus.push({ name: 'Graphiques Intel', vendor: 'intel', vram_gb: 0 });
    } else if (vendor === '0x10de' && !skipNvidia) {
      gpus.push({ name: 'Carte NVIDIA (pilote nvidia-smi absent)', vendor: 'nvidia', vram_gb: 0 });
    }
  }
  return gpus;
}

async function windowsGpus(skipNvidia) {
  const script = "Get-ItemProperty 'HKLM:\\SYSTEM\\CurrentControlSet\\Control\\Class\\{4d36e968-e325-11ce-bfc1-08002be10318}\\0*' " +
    "-ErrorAction SilentlyContinue | ForEach-Object { [pscustomobject]@{ name = $_.DriverDesc; " +
    "mem = $_.'HardwareInformation.qwMemorySize' } } | ConvertTo-Json -Compress";
  let list = [];
  try {
    const parsed = JSON.parse((await powershell(script)) || '[]');
    list = Array.isArray(parsed) ? parsed : [parsed];
  } catch { /* lecture impossible */ }
  const gpus = [];
  for (const item of list) {
    if (!item || typeof item.name !== 'string') continue;
    let size = item.mem;
    if (Array.isArray(size)) size = size.reduce((acc, byte, i) => acc + byte * 256 ** i, 0);
    size = Number(size) || 0;
    const low = item.name.toLowerCase();
    let vendor;
    if (low.includes('nvidia')) {
      if (skipNvidia) continue;
      vendor = 'nvidia';
    } else if (low.includes('amd') || low.includes('radeon')) vendor = 'amd';
    else if (low.includes('intel')) vendor = 'intel';
    else continue;
    gpus.push({ name: item.name, vendor, vram_gb: size / GIB });
  }
  return gpus;
}

async function gpuInfo(cpuName) {
  if (process.platform === 'darwin') {
    if (os.arch() === 'arm64') {
      return { gpus: [{ name: cpuName + ' (GPU intégré)', vendor: 'apple', vram_gb: 0, usable: true }], unified: true };
    }
    return { gpus: [], unified: false };
  }
  const gpus = await nvidiaGpus();
  const found = gpus.length > 0;
  gpus.push(...(process.platform === 'linux' ? linuxDrmGpus(found) : await windowsGpus(found)));
  for (const gpu of gpus) {
    // Les puces intégrées n'ont que peu de mémoire dédiée : elles ne sont pas comptées.
    gpu.usable = (gpu.vendor === 'nvidia' || gpu.vendor === 'amd') && gpu.vram_gb >= 3.5;
    gpu.vram_gb = round1(gpu.vram_gb);
  }
  return { gpus, unified: false };
}

// ---------------------------------------------------------------- disque
function modelsDir() {
  return process.env.OLLAMA_MODELS || path.join(os.homedir(), '.ollama', 'models');
}

function diskFreeGb(target) {
  let dir = path.resolve(target);
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  try {
    const stat = fs.statfsSync(dir);
    return (stat.bavail * stat.bsize) / GIB;
  } catch {
    return 0;
  }
}

function diskTotalGb(target) {
  let dir = path.resolve(target);
  while (!fs.existsSync(dir) && path.dirname(dir) !== dir) dir = path.dirname(dir);
  try {
    const stat = fs.statfsSync(dir);
    return (stat.blocks * stat.bsize) / GIB;
  } catch {
    return 0;
  }
}

async function detect() {
  const cpu = await cpuInfo();
  const [total, available] = await memoryInfo();
  const { gpus, unified } = await gpuInfo(cpu.name);
  const dir = modelsDir();
  return {
    os: osName(),
    os_version: os.release(),
    os_pretty: await osPretty(),
    arch: os.arch(),
    cpu,
    ram_gb: round1(total),
    ram_free_gb: round1(available),
    gpus,
    unified,
    disk_free_gb: round1(diskFreeGb(dir)),
    disk_total_gb: round1(diskTotalGb(dir)),
  };
}

module.exports = { detect, osName, run, powershell, memoryInfo, diskFreeGb, diskTotalGb, modelsDir, nvidiaPath, readText, GIB };
