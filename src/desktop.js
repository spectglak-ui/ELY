'use strict';
// Contrôle du bureau : capture d'écran (vision / OCR), pilotage souris & clavier en temps réel,
// et lancement de musique sur Spotify ou une plateforme / lecteur local.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const config = require('./config');
const { native } = require('./native');
const pythonEnv = require('./python-env');

const NAMES = ['capture_screen', 'desktop_state', 'desktop_sequence', 'mouse_control', 'keyboard_type', 'play_media'];
const SENSITIVE = ['capture_screen', 'desktop_sequence', 'mouse_control', 'keyboard_type', 'play_media'];

const tool = (name, description, properties, required) => ({
  type: 'function',
  function: { name, description, parameters: { type: 'object', properties, required } },
});

function definitions() {
  return [
    tool('desktop_state', 'Donne l\u2019état instantané du bureau : titre de la fenêtre active, position du curseur (x, y) et taille de l\u2019écran.', {}, []),
    tool('capture_screen', 'Prend une capture de l\u2019écran actuel (avec titre de fenêtre active, position souris et lecture vision ou OCR). L\u2019utilisateur peut devoir autoriser.',
      { reason: { type: 'string', description: 'Pourquoi observer l\u2019écran' } }, []),
    tool('desktop_sequence', 'Exécute une suite ordonnée d\u2019actions souris/clavier/attente en une seule validation (jusqu\u2019à 15 étapes), puis observe éventuellement l\u2019écran à la fin.',
      {
        steps: {
          type: 'array',
          description: 'Liste ordonnée d\u2019étapes : { action: "move"|"click"|"double_click"|"right_click"|"scroll"|"type"|"key"|"wait", x, y, delta, text, key, ms }',
          items: {
            type: 'object',
            properties: {
              action: { type: 'string', enum: ['move', 'click', 'double_click', 'right_click', 'scroll', 'type', 'key', 'wait'] },
              x: { type: 'integer' },
              y: { type: 'integer' },
              delta: { type: 'integer' },
              text: { type: 'string' },
              key: { type: 'string' },
              ms: { type: 'integer' },
            },
            required: ['action'],
          },
        },
        observe_after: { type: 'boolean', description: 'true pour prendre une capture d\u2019écran juste après la séquence' },
      }, ['steps']),
    tool('mouse_control', 'Déplace la souris à l\u2019écran ou effectue un clic / défilement en temps réel. L\u2019utilisateur peut devoir autoriser.',
      {
        action: { type: 'string', enum: ['move', 'click', 'double_click', 'right_click', 'scroll', 'position'], description: 'Action souris' },
        x: { type: 'integer', description: 'Coordonnée horizontale X en pixels' },
        y: { type: 'integer', description: 'Coordonnée verticale Y en pixels' },
        delta: { type: 'integer', description: 'Pour scroll : positif = haut, négatif = bas (ex. -300)' },
      }, ['action']),
    tool('keyboard_type', 'Écrit du texte au clavier en temps réel dans la fenêtre active ou envoie un raccourci clavier. L\u2019utilisateur doit autoriser.',
      {
        text: { type: 'string', description: 'Texte à taper en temps réel (facultatif si key est fourni)' },
        key: { type: 'string', enum: ['', 'enter', 'tab', 'escape', 'space', 'backspace', 'ctrl+c', 'ctrl+v', 'ctrl+a', 'alt+tab', 'media_play_pause', 'media_next', 'media_prev'], description: 'Touche ou raccourci spécial' },
      }, []),
    tool('play_media', 'Lance une musique, un album, une playlist ou un contrôle multimédia sur Spotify, YouTube Music, Deezer ou un lecteur local. L\u2019utilisateur doit autoriser.',
      {
        platform: { type: 'string', enum: ['spotify', 'youtube_music', 'deezer', 'vlc', 'local'], description: 'Plateforme ou lecteur cible' },
        query: { type: 'string', description: 'Nom de la playlist, titre, artiste, lien spotify:/https: ou chemin de fichier audio' },
        kind: { type: 'string', enum: ['playlist', 'track', 'artist', 'album', 'search'], description: 'Type de recherche (défaut : playlist ou search)' },
        control: { type: 'string', enum: ['', 'play_pause', 'next', 'previous'], description: 'Commande directe lecture/suivant/précédent (facultatif)' },
      }, ['platform']),
  ];
}

function runPowerShell(script, env = {}, timeout = 15000) {
  const ps = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise((resolve, reject) => {
    const child = spawn(ps, ['-NoProfile', '-NonInteractive', '-STA', '-Command', script], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, ...env },
    });
    let out = '';
    let err = '';
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch { /* ignoré */ }
      reject(new Error('Délai dépassé pour l\u2019action bureau.'));
    }, timeout);
    child.stdout.on('data', (c) => { out += c.toString('utf8'); });
    child.stderr.on('data', (c) => { err += c.toString('utf8'); });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out.trim());
      else reject(new Error(err.trim().split('\n').pop() || `Erreur PowerShell (${code})`));
    });
  });
}

function capturesDir() {
  const dir = path.join(config.dataDir(), 'captures');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

/** Capture l'écran principal en PNG et renvoie { path, base64, width, height }. */
async function captureScreen({ host } = {}) {
  const name = `ecran-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.png`;
  const target = path.join(capturesDir(), name);
  if (host && typeof host.captureScreen === 'function') {
    const shot = await host.captureScreen(target);
    if (shot && shot.base64) return shot;
  }
  if (process.platform !== 'win32') {
    throw new Error('Capture d\u2019écran automatique prise en charge via Electron ou Windows PowerShell.');
  }
  const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$bounds = [System.Windows.Forms.SystemInformation]::VirtualScreen
$bmp = New-Object System.Drawing.Bitmap($bounds.Width, $bounds.Height)
$g = [System.Drawing.Graphics]::FromImage($bmp)
$g.CopyFromScreen($bounds.Location, [System.Drawing.Point]::Empty, $bounds.Size)
$bmp.Save($env:ELY_SHOT, [System.Drawing.Imaging.ImageFormat]::Png)
$g.Dispose()
$bmp.Dispose()
Write-Output "$($bounds.Width)x$($bounds.Height)"
`;
  const dims = await runPowerShell(script, { ELY_SHOT: target }, 15000);
  const [w, h] = dims.split('x').map((n) => parseInt(n, 10) || 0);
  const data = fs.readFileSync(target);
  return { path: target, base64: data.toString('base64'), width: w, height: h };
}

/** Tente un OCR rapide sur la capture si PaddleOCR est installé dans le venv ELY. */
async function tryOcr(imagePath) {
  if (!pythonEnv.venvReady()) return '';
  const pkgs = await pythonEnv.listInstalled();
  if (!pkgs.has('paddleocr')) return '';
  return new Promise((resolve) => {
    const py = pythonEnv.venvPython();
    const code = 'import logging, sys; logging.disable(logging.WARNING); from paddleocr import PaddleOCR; '
      + 'r = PaddleOCR(use_angle_cls=True, lang="fr", show_log=False).ocr(sys.argv[1], cls=True); '
      + 'print("\\n".join(it[1][0] for b in (r or []) for it in (b or []) if it and len(it)>=2 and it[1]))';
    const child = spawn(py, ['-c', code, imagePath], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] });
    let out = '';
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch {} resolve(''); }, 25000);
    child.stdout.on('data', (c) => { if (out.length < 15000) out += c.toString('utf8'); });
    child.on('close', () => { clearTimeout(timer); resolve(out.trim()); });
    child.on('error', () => { clearTimeout(timer); resolve(''); });
  });
}

function prepare(name, args) {
  args = args && typeof args === 'object' ? args : {};
  if (name === 'desktop_state') {
    return { name, display: 'Lire la fenêtre active, la souris et la résolution' };
  }
  if (name === 'capture_screen') {
    return { name, display: 'Capture de l\u2019écran actuel (.png)' };
  }
  if (name === 'desktop_sequence') {
    const rawSteps = Array.isArray(args.steps) ? args.steps : [];
    if (!rawSteps.length) throw new Error('Indique au moins une étape dans steps.');
    if (rawSteps.length > 15) throw new Error('Maximum 15 étapes par séquence.');
    const steps = rawSteps.map((step, i) => {
      if (!step || typeof step !== 'object') throw new Error(`Étape ${i + 1} invalide.`);
      const action = String(step.action || '');
      if (action === 'wait') {
        const ms = Math.min(5000, Math.max(50, Math.round(Number(step.ms) || 300)));
        return { action, ms, label: `pause ${ms} ms` };
      }
      if (action === 'type' || action === 'key') {
        const prep = prepare('keyboard_type', { text: action === 'type' ? step.text : '', key: action === 'key' ? step.key : '' });
        return { action, prep, label: prep.display.replace('Clavier : ', '') };
      }
      const prep = prepare('mouse_control', step);
      return { action, prep, label: prep.display.replace('Souris : ', '') };
    });
    const observeAfter = args.observe_after === true || args.observe_after === 'true';
    const summary = steps.map((s, i) => `${i + 1}. ${s.label}`).join('\n');
    return {
      name, steps, observeAfter,
      display: `Séquence bureau (${steps.length} étape${steps.length > 1 ? 's' : ''}${observeAfter ? ' + capture' : ''}) :\n${summary}`,
    };
  }
  if (name === 'mouse_control') {
    const action = String(args.action || 'position');
    if (!['move', 'click', 'double_click', 'right_click', 'scroll', 'position'].includes(action)) {
      throw new Error('Action souris inconnue.');
    }
    const x = args.x !== undefined ? Math.round(Number(args.x)) : null;
    const y = args.y !== undefined ? Math.round(Number(args.y)) : null;
    if (['move', 'click', 'double_click', 'right_click'].includes(action) && (!Number.isFinite(x) || !Number.isFinite(y))) {
      throw new Error('Indique les coordonnées x et y en pixels.');
    }
    const delta = args.delta !== undefined ? Math.round(Number(args.delta)) : -300;
    const desc = action === 'position' ? 'Lire la position actuelle de la souris'
      : action === 'scroll' ? `Défiler la molette (${delta})`
        : `${action} à (${x}, ${y})`;
    return { name, action, x, y, delta, display: `Souris : ${desc}` };
  }
  if (name === 'keyboard_type') {
    const text = args.text === undefined || args.text === null ? '' : String(args.text);
    const key = String(args.key || '');
    if (text.length > 2000) throw new Error('Texte trop long (max 2000 caractères).');
    if (!text && !key) throw new Error('Indique un texte ou une touche à envoyer.');
    const shown = [text ? `écrire « ${text.slice(0, 80)}${text.length > 80 ? '…' : ''} »` : '', key ? `touche ${key}` : ''].filter(Boolean).join(' + ');
    return { name, text, key, display: `Clavier : ${shown}` };
  }
  if (name === 'play_media') {
    const platform = String(args.platform || 'spotify');
    const query = String(args.query || '').trim().slice(0, 300);
    const kind = String(args.kind || 'playlist');
    const control = String(args.control || '');
    if (!query && !control) throw new Error('Indique le nom de la playlist/musique ou un contrôle (play_pause, next, previous).');
    return {
      name, platform, query, kind, control,
      display: control ? `Contrôle multimédia (${platform}) : ${control}` : `${platform} (${kind}) : ${query}`,
    };
  }
  throw new Error(`Outil bureau inconnu : ${name}`);
}

const WIN32_MOUSE_TYPE = `
Add-Type @"
using System;
using System.Runtime.InteropServices;
public class ElyInput {
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int X, int Y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, int dx, int dy, int dwData, UIntPtr dwExtraInfo);
  [DllImport("user32.dll")] public static extern void keybd_event(byte bVk, byte bScan, uint dwFlags, UIntPtr dwExtraInfo);
}
"@
`;

async function executeMouse(prep) {
  if (process.platform !== 'win32') throw new Error('Contrôle souris disponible uniquement sous Windows pour le moment.');
  if (native.available()) {
    try {
      const res = await native.call('mouse', {
        action: prep.action,
        x: prep.x ?? 0,
        y: prep.y ?? 0,
        delta: prep.delta ?? -300,
      });
      if (prep.action === 'position') return { ok: true, text: `Position actuelle du curseur : ${res.text}` };
      return { ok: true, text: `Action souris effectuée : ${prep.display}` };
    } catch { /* repli PowerShell si besoin */ }
  }
  if (prep.action === 'position') {
    const pos = await runPowerShell('Add-Type -AssemblyName System.Windows.Forms; $p=[System.Windows.Forms.Cursor]::Position; Write-Output "$($p.X),$($p.Y)"');
    return { ok: true, text: `Position actuelle du curseur : ${pos}` };
  }
  let body = '';
  if (prep.action === 'move') body = `[ElyInput]::SetCursorPos(${prep.x}, ${prep.y}) | Out-Null`;
  if (prep.action === 'click') {
    body = `[ElyInput]::SetCursorPos(${prep.x}, ${prep.y}) | Out-Null; Start-Sleep -Milliseconds 40; [ElyInput]::mouse_event(0x02,0,0,0,[UIntPtr]::Zero); [ElyInput]::mouse_event(0x04,0,0,0,[UIntPtr]::Zero)`;
  }
  if (prep.action === 'double_click') {
    body = `[ElyInput]::SetCursorPos(${prep.x}, ${prep.y}) | Out-Null; Start-Sleep -Milliseconds 40; for($i=0;$i -lt 2;$i++){ [ElyInput]::mouse_event(0x02,0,0,0,[UIntPtr]::Zero); [ElyInput]::mouse_event(0x04,0,0,0,[UIntPtr]::Zero); Start-Sleep -Milliseconds 60 }`;
  }
  if (prep.action === 'right_click') {
    body = `[ElyInput]::SetCursorPos(${prep.x}, ${prep.y}) | Out-Null; Start-Sleep -Milliseconds 40; [ElyInput]::mouse_event(0x08,0,0,0,[UIntPtr]::Zero); [ElyInput]::mouse_event(0x10,0,0,0,[UIntPtr]::Zero)`;
  }
  if (prep.action === 'scroll') {
    body = `[ElyInput]::mouse_event(0x0800, 0, 0, ${prep.delta}, [UIntPtr]::Zero)`;
  }
  await runPowerShell(`${WIN32_MOUSE_TYPE}\n${body}`);
  return { ok: true, text: `Action souris effectuée : ${prep.display}` };
}

const KEY_MAP = {
  enter: '{ENTER}',
  tab: '{TAB}',
  escape: '{ESC}',
  space: ' ',
  backspace: '{BACKSPACE}',
  'ctrl+c': '^c',
  'ctrl+v': '^v',
  'ctrl+a': '^a',
  'alt+tab': '%{TAB}',
};

const MEDIA_VK = {
  media_play_pause: 0xB3,
  media_next: 0xB0,
  media_prev: 0xB1,
  play_pause: 0xB3,
  next: 0xB0,
  previous: 0xB1,
};

async function sendMediaVk(code) {
  if (process.platform !== 'win32') throw new Error('Contrôle multimédia clavier disponible uniquement sous Windows.');
  if (native.available()) {
    const map = { 0xB3: 'media_play_pause', 0xB0: 'media_next', 0xB1: 'media_prev' };
    if (map[code]) {
      try {
        await native.call('keyboard', { text: '', key: map[code] });
        return;
      } catch { /* repli PowerShell */ }
    }
  }
  const script = `${WIN32_MOUSE_TYPE}
[ElyInput]::keybd_event(${code}, 0, 0, [UIntPtr]::Zero)
[ElyInput]::keybd_event(${code}, 0, 2, [UIntPtr]::Zero)
`;
  await runPowerShell(script);
}

async function executeKeyboard(prep) {
  if (process.platform !== 'win32') throw new Error('Saisie clavier disponible uniquement sous Windows pour le moment.');
  if (native.available()) {
    try {
      await native.call('keyboard', { text: prep.text || '', key: prep.key || '' });
      if (prep.key && prep.key in MEDIA_VK && !prep.text) {
        return { ok: true, text: `Touche multimédia envoyée : ${prep.key}` };
      }
      return { ok: true, text: `Saisie effectuée : ${prep.display}` };
    } catch { /* repli PowerShell */ }
  }
  if (prep.key && prep.key in MEDIA_VK) {
    await sendMediaVk(MEDIA_VK[prep.key]);
    if (!prep.text) return { ok: true, text: `Touche multimédia envoyée : ${prep.key}` };
  }
  let script = 'Add-Type -AssemblyName System.Windows.Forms\n';
  if (prep.text) {
    // Pour taper proprement tous les accents/Unicode en temps réel, on passe chaque caractère échappé à SendKeys.SendWait
    script += `
$txt = $env:ELY_TYPE_TEXT
$sb = New-Object System.Text.StringBuilder
foreach ($ch in $txt.ToCharArray()) {
  if ($ch -eq "\`r") { continue }
  if ($ch -eq "\`n") { [void]$sb.Append("{ENTER}") }
  elseif ("+^%~(){}[]".IndexOf($ch) -ge 0) { [void]$sb.Append("{").Append($ch).Append("}") }
  else { [void]$sb.Append($ch) }
}
[System.Windows.Forms.SendKeys]::SendWait($sb.ToString())
`;
  }
  if (prep.key && prep.key in KEY_MAP) {
    script += `\n[System.Windows.Forms.SendKeys]::SendWait('${KEY_MAP[prep.key]}')\n`;
  }
  await runPowerShell(script, { ELY_TYPE_TEXT: prep.text || '' });
  return { ok: true, text: `Saisie effectuée : ${prep.display}` };
}

function buildMediaUri({ platform, query, kind }) {
  if (!query) return '';
  if (/^(spotify:|https?:\/\/)/i.test(query)) return query;
  if (platform === 'spotify') {
    if (kind === 'playlist') return `spotify:search:${encodeURIComponent(query)}:playlists`;
    return `spotify:search:${encodeURIComponent(query)}`;
  }
  if (platform === 'youtube_music') return `https://music.youtube.com/search?q=${encodeURIComponent(query)}`;
  if (platform === 'deezer') return `https://www.deezer.com/search/${encodeURIComponent(query)}`;
  return query;
}

async function openUriNative(target) {
  if (process.platform === 'win32') {
    if (native.available()) {
      try {
        await native.call('open_uri', { uri: target });
        return;
      } catch { /* repli PowerShell */ }
    }
    await runPowerShell("Start-Process -FilePath $env:ELY_MEDIA_URI", { ELY_MEDIA_URI: target });
    return;
  }
  const cmd = process.platform === 'darwin' ? 'open' : 'xdg-open';
  await new Promise((resolve, reject) => {
    const child = spawn(cmd, [target], { detached: true, stdio: 'ignore' });
    child.on('error', reject);
    child.unref();
    setTimeout(resolve, 200);
  });
}

async function executeMedia(prep) {
  if (prep.control && prep.control in MEDIA_VK) {
    await sendMediaVk(MEDIA_VK[prep.control]);
    return { ok: true, text: `Contrôle multimédia envoyé (${prep.control}).` };
  }
  const uri = buildMediaUri(prep);
  if (!uri) throw new Error('Aucune cible multimédia valide.');
  await openUriNative(uri);
  return { ok: true, text: `Ouvert sur ${prep.platform} : ${uri}` };
}

async function getLiveState() {
  if (process.platform !== 'win32') {
    return { window: '(non disponible hors Windows)', cursor: '?', screen: '?' };
  }
  if (native.available()) {
    try {
      const res = await native.call('desktop_state');
      return { window: res.window || '', cursor: res.cursor || '?', screen: res.screen || '?' };
    } catch { /* repli PowerShell */ }
  }
  const script = `
Add-Type -AssemblyName System.Windows.Forms
Add-Type @"
using System;
using System.Text;
using System.Runtime.InteropServices;
public class ElyWin {
  [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
  [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr hWnd, StringBuilder text, int count);
}
"@
$h = [ElyWin]::GetForegroundWindow()
$sb = New-Object System.Text.StringBuilder 256
[void][ElyWin]::GetWindowText($h, $sb, 256)
$p = [System.Windows.Forms.Cursor]::Position
$b = [System.Windows.Forms.SystemInformation]::VirtualScreen
$obj = @{ window = $sb.ToString(); cursor = "$($p.X),$($p.Y)"; screen = "$($b.Width)x$($b.Height)" }
$obj | ConvertTo-Json -Compress
`;
  try {
    const raw = await runPowerShell(script, {}, 6000);
    return JSON.parse(raw);
  } catch {
    return { window: '', cursor: '?', screen: '?' };
  }
}

async function execute(name, prep, { host, canVision = false } = {}) {
  try {
    if (name === 'desktop_state') {
      const state = await getLiveState();
      return {
        ok: true,
        text: `Fenêtre active : ${state.window || '(aucun titre)'} | Écran : ${state.screen} | Souris : (${state.cursor})`,
      };
    }
    if (name === 'capture_screen') {
      const [shot, state] = await Promise.all([captureScreen({ host }), getLiveState()]);
      const stateLine = `Fenêtre active : ${state.window || '(inconnu)'} | Souris : (${state.cursor})`;
      if (canVision) {
        return {
          ok: true,
          text: `Capture d\u2019écran enregistrée (${shot.width}x${shot.height}) : ${shot.path}\n${stateLine}\nL\u2019image est jointe pour analyse visuelle.`,
          images: [shot.base64],
          path: shot.path,
        };
      }
      const ocr = await tryOcr(shot.path);
      return {
        ok: true,
        text: ocr
          ? `Capture d\u2019écran enregistrée (${shot.width}x${shot.height}) : ${shot.path}\n${stateLine}\nTexte détecté à l\u2019écran (OCR) :\n${ocr}`
          : `Capture d\u2019écran enregistrée (${shot.width}x${shot.height}) : ${shot.path}\n${stateLine}\nCe modèle n\u2019a pas la capacité Vision (et PaddleOCR n\u2019est pas installé dans Modules).`,
        path: shot.path,
      };
    }
    if (name === 'desktop_sequence') {
      const logs = [];
      for (const step of prep.steps) {
        if (step.action === 'wait') {
          await new Promise((r) => setTimeout(r, step.ms));
          logs.push(`Pause ${step.ms} ms`);
        } else if (step.action === 'type' || step.action === 'key') {
          const r = await executeKeyboard(step.prep);
          logs.push(r.text);
        } else {
          const r = await executeMouse(step.prep);
          logs.push(r.text);
        }
      }
      if (prep.observeAfter) {
        const cap = await execute('capture_screen', {}, { host, canVision });
        return {
          ok: true,
          text: `${logs.join('\n')}\n\n${cap.text}`,
          images: cap.images,
          path: cap.path,
        };
      }
      const state = await getLiveState();
      return {
        ok: true,
        text: `${logs.join('\n')}\nFenêtre active : ${state.window || '(inconnu)'} | Souris : (${state.cursor})`,
      };
    }
    if (name === 'mouse_control') return await executeMouse(prep);
    if (name === 'keyboard_type') return await executeKeyboard(prep);
    if (name === 'play_media') return await executeMedia(prep);
    return { ok: false, text: `Erreur : outil inconnu ${name}` };
  } catch (err) {
    return { ok: false, text: `Erreur : ${err.message}` };
  }
}

module.exports = {
  NAMES,
  SENSITIVE,
  definitions,
  prepare,
  execute,
  captureScreen,
  getLiveState,
  buildMediaUri,
  tryOcr,
};
