'use strict';
// La voix de Bunny, sans rien envoyer hors de la machine : synthèse avec Piper ou un serveur local,
// reconnaissance de la parole avec whisper.cpp.
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const companion = require('./companion');
const { EngineError } = require('./engine');
const { normalizeUrl } = require('./engine-openai');

const MAX_TEXT = 1200;
const MAX_AUDIO = 25 * 1024 * 1024;
const TIMEOUT = 60000;

/** Lance un programme sans interpréteur de commandes ; le texte passe par l'entrée standard. */
function run(program, args, { input, signal, timeout = TIMEOUT, label } = {}) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(program, args, { windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, PYTHONUTF8: '1' } });
    } catch (err) {
      reject(new EngineError(`${label} ne peut pas être lancé : ${err.message}`));
      return;
    }
    let out = '';
    let errors = '';
    let done = false;
    const finish = (err) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      if (signal) signal.removeEventListener('abort', abort);
      if (err) reject(err);
      else resolve(out);
    };
    const kill = (message) => {
      try {
        child.kill('SIGKILL');
      } catch { /* déjà terminé */ }
      finish(new EngineError(message));
    };
    const abort = () => kill('Annulé.');
    const timer = setTimeout(() => kill(`${label} n\u2019a pas répondu à temps.`), timeout);
    if (signal) {
      if (signal.aborted) return abort();
      signal.addEventListener('abort', abort, { once: true });
    }
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk) => { if (out.length < 100000) out += chunk; });
    child.stderr.on('data', (chunk) => { errors = (errors + chunk).slice(-2000); });
    child.on('error', (err) => finish(new EngineError(`${label} ne peut pas être lancé : ${err.message}`)));
    child.on('close', (code) => {
      if (code === 0) return finish();
      const detail = errors.trim().split('\n').pop() || `code ${code}`;
      finish(new EngineError(`${label} a échoué : ${detail.slice(0, 300)}`));
    });
    child.stdin.on('error', () => { /* le programme s'est arrêté avant de lire */ });
    child.stdin.end(input || '', 'utf8');
  });
}

async function withTempDir(work) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ely-voix-'));
  try {
    return await work(dir);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

/** Un programme ou un modèle choisi dans les réglages : il doit toujours exister. */
function chosenFile(file, label) {
  if (!file) throw new EngineError(`Choisis d\u2019abord ${label} dans les réglages de Bunny.`);
  if (!fs.existsSync(file)) throw new EngineError(`Fichier introuvable : ${file}`);
  return file;
}

async function piper(text, settings, signal) {
  let programPath = settings.piper_path;
  if (!programPath) {
    const detected = companion.detectPiperProgram(settings);
    if (detected.found) programPath = detected.path;
  }
  const program = chosenFile(programPath, 'le programme Piper');
  const voicePath = settings.piper_voice || companion.resolvePiperVoice(settings);
  const model = chosenFile(voicePath, 'la voix Piper (.onnx)');
  // La hauteur est obtenue en changeant la vitesse de lecture : on compense ici pour garder le débit choisi.
  const length = settings.voice_pitch / settings.voice_rate;
  return withTempDir(async (dir) => {
    const output = path.join(dir, 'voix.wav');
    await run(program, ['--model', model, '--output_file', output, '--length_scale', length.toFixed(3)],
      { input: text.replace(/\s+/g, ' ') + '\n', signal, label: 'Piper' });
    if (!fs.existsSync(output)) throw new EngineError('Piper n\u2019a produit aucun son.');
    if (fs.statSync(output).size > MAX_AUDIO) throw new EngineError('Fichier audio trop grand.');
    return fs.readFileSync(output);
  });
}

/** Serveur local qui imite l'API de synthèse vocale d'OpenAI (Chatterbox, LocalAI, openedai-speech…). */
async function server(text, settings, signal) {
  if (!settings.tts_url) throw new EngineError('Indique l\u2019adresse de ton serveur de voix dans les réglages de Bunny.');
  const base = normalizeUrl(settings.tts_url);
  const speed = Math.min(4, Math.max(0.25, settings.voice_rate / settings.voice_pitch));
  const limit = AbortSignal.any([AbortSignal.timeout(TIMEOUT), ...(signal ? [signal] : [])]);
  let response;
  try {
    response = await fetch(`${base}/v1/audio/speech`, {
      method: 'POST',
      redirect: 'error',
      signal: limit,
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        model: settings.tts_model || 'tts-1', voice: settings.tts_voice || 'alloy',
        input: text, response_format: 'wav', speed: Math.round(speed * 100) / 100,
      }),
    });
  } catch (err) {
    if (signal && signal.aborted) throw new EngineError('Annulé.');
    throw new EngineError(`Le serveur de voix ne répond pas (${base}).`);
  }
  if (!response.ok) throw new EngineError(`Le serveur de voix a répondu ${response.status}.`);
  const chunks = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.length;
    if (size > MAX_AUDIO) throw new EngineError('Fichier audio trop grand.');
    chunks.push(chunk);
  }
  if (!size) throw new EngineError('Le serveur de voix n\u2019a rien renvoyé.');
  return Buffer.concat(chunks);
}

/** Renvoie le son (octets d'un fichier audio) pour un morceau de texte. */
async function synthesize(raw, settings, signal) {
  const text = String(raw || '').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, ' ').trim().slice(0, MAX_TEXT);
  if (!text) throw new EngineError('Rien à dire.');
  if (settings.voice_engine === 'piper') return piper(text, settings, signal);
  if (settings.voice_engine === 'server') return server(text, settings, signal);
  throw new EngineError('La voix de l\u2019ordinateur est jouée directement par la fenêtre.');
}

/** Transcrit un enregistrement (WAV 16 kHz mono) avec whisper.cpp. */
async function transcribe(wav, settings, signal) {
  const program = chosenFile(settings.whisper_path, 'le programme whisper-cli');
  const model = chosenFile(settings.whisper_model, 'le modèle Whisper');
  const data = Buffer.from(wav);
  if (data.length < 44 || data.length > MAX_AUDIO || data.toString('ascii', 0, 4) !== 'RIFF' || data.toString('ascii', 8, 12) !== 'WAVE') {
    throw new EngineError('Enregistrement non valide.');
  }
  return withTempDir(async (dir) => {
    const input = path.join(dir, 'parole.wav');
    fs.writeFileSync(input, data);
    const out = await run(program, ['-m', model, '-f', input, '-l', settings.whisper_lang || 'fr', '-nt', '-np'],
      { signal, timeout: 120000, label: 'Whisper' });
    // Whisper signale les silences par des annotations comme [BLANK_AUDIO] ou (musique).
    return out.replace(/\[[^\]\n]*\]|\([^)\n]*\)/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 4000);
  });
}

module.exports = { synthesize, transcribe, run, MAX_TEXT };
