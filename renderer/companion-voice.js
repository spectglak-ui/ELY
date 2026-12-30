'use strict';
/* La voix de Bunny (lecture) et le micro (écoute). Utilise api() de common.js. */

const Voice = (() => {
  let look = null;
  let ctx = null;
  let epoch = 0;               // change à chaque arrêt : tout ce qui est plus ancien est abandonné
  let making = Promise.resolve();
  let playing = Promise.resolve();
  let source = null;
  let pending = 0;
  const listeners = { level: () => {}, state: () => {}, error: () => {} };
  let lastProblem = '';
  // Un même problème de voix n'est signalé qu'une fois, pas à chaque phrase.
  const report = (message) => {
    if (message === lastProblem) return;
    lastProblem = message;
    listeners.error(message);
  };
  const voiceKey = (s) => s && [s.voice_engine, s.voice_name, s.piper_path, s.piper_voice, s.tts_url, s.tts_voice, s.tts_model].join('|');

  const audio = () => {
    if (!ctx) ctx = new AudioContext();
    if (ctx.state === 'suspended') ctx.resume();
    return ctx;
  };

  /** Voix installées sur l'ordinateur uniquement (aucune voix en ligne). */
  function systemVoices() {
    return window.speechSynthesis ? speechSynthesis.getVoices().filter((v) => v.localService) : [];
  }
  function systemVoice() {
    const voices = systemVoices();
    return voices.find((v) => v.name === look.voice_name)
      || voices.find((v) => v.lang.toLowerCase().startsWith('fr')) || voices[0] || null;
  }

  function speakSystem(text, mine) {
    return new Promise((resolve) => {
      const voice = systemVoice();
      if (!voice) {
        report('Aucune voix installée sur cet ordinateur. Ajoute-en une dans les réglages du système, ou utilise Piper.');
        return resolve();
      }
      const u = new SpeechSynthesisUtterance(text);
      u.voice = voice;
      u.lang = voice.lang;
      u.rate = look.voice_rate;
      u.pitch = look.voice_pitch;
      u.volume = look.volume;
      let flap = null;
      let over = false;
      const done = () => {
        if (over) return;
        over = true;
        clearInterval(flap);
        clearTimeout(guard);
        listeners.level(0);
        resolve();
      };
      // La synthèse du système ne donne pas le son : la bouche bouge au hasard pendant qu'elle parle.
      u.onstart = () => { flap = setInterval(() => listeners.level(mine === epoch ? 0.2 + Math.random() * 0.8 : 0), 110); };
      u.onend = done;
      u.onerror = done;
      const guard = setTimeout(done, 6000 + (text.length * 130) / look.voice_rate);
      speechSynthesis.speak(u);
    });
  }

  function playBuffer(buffer, mine) {
    return new Promise((resolve) => {
      if (mine !== epoch) return resolve();
      const c = audio();
      const node = c.createBufferSource();
      const gain = c.createGain();
      const meter = c.createAnalyser();
      meter.fftSize = 512;
      node.buffer = buffer;
      node.playbackRate.value = look.voice_pitch;
      gain.gain.value = look.volume;
      node.connect(meter);
      meter.connect(gain);
      gain.connect(c.destination);
      const samples = new Uint8Array(meter.fftSize);
      // La bouche suit le volume réel du son.
      const timer = setInterval(() => {
        meter.getByteTimeDomainData(samples);
        let sum = 0;
        for (const v of samples) sum += ((v - 128) / 128) ** 2;
        listeners.level(Math.min(1, Math.sqrt(sum / samples.length) * 5));
      }, 50);
      node.onended = () => {
        clearInterval(timer);
        listeners.level(0);
        if (source === node) source = null;
        resolve();
      };
      source = node;
      node.start();
      return undefined;
    });
  }

  function say(text) {
    if (!look || !look.voice_enabled || !text) return;
    const mine = epoch;
    pending += 1;
    if (pending === 1) listeners.state(true);
    let ready = Promise.resolve(null);
    if (look.voice_engine !== 'system') {
      // La phrase suivante est préparée pendant que la précédente est jouée.
      ready = making = making.then(async () => {
        if (mine !== epoch) return null;
        try {
          const bytes = await api('speak', { text });
          if (mine !== epoch) return null;
          return await audio().decodeAudioData(new Uint8Array(bytes).slice().buffer);
        } catch (err) {
          if (mine === epoch) report(err.message || 'La voix n’a pas pu être produite.');
          return null;
        }
      });
    }
    playing = playing.then(async () => {
      const buffer = await ready;
      if (mine !== epoch) return;
      if (look.voice_engine === 'system') await speakSystem(text, mine);
      else if (buffer) await playBuffer(buffer, mine);
    }).catch(() => {}).finally(() => {
      if (mine !== epoch) return;
      pending -= 1;
      if (!pending) listeners.state(false);
    });
  }

  function stop() {
    const active = pending > 0;
    epoch += 1;
    pending = 0;
    making = Promise.resolve();
    playing = Promise.resolve();
    if (window.speechSynthesis) speechSynthesis.cancel();
    if (source) {
      try { source.stop(); } catch { /* déjà arrêté */ }
      source = null;
    }
    if (active) {
      api('stopSpeaking').catch(() => {});
      listeners.level(0);
      listeners.state(false);
    }
  }

  return {
    say,
    stop,
    systemVoices,
    configure(next) {
      if (voiceKey(next) !== voiceKey(look)) lastProblem = '';
      look = next;
    },
    retry() { lastProblem = ''; },
    on(name, callback) { listeners[name] = callback; },
    get busy() { return pending > 0; },
  };
})();

/* ---------- Micro ---------- */
const Mic = (() => {
  let recorder = null;
  let stream = null;
  let chunks = [];
  let limit = null;
  let vadTimer = null;
  let vadCtx = null;

  function wavBytes(samples, rate) {
    const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
    const text = (at, value) => { for (let i = 0; i < value.length; i++) view.setUint8(at + i, value.charCodeAt(i)); };
    text(0, 'RIFF');
    view.setUint32(4, 36 + samples.length * 2, true);
    text(8, 'WAVE');
    text(12, 'fmt ');
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true);
    view.setUint16(22, 1, true);
    view.setUint32(24, rate, true);
    view.setUint32(28, rate * 2, true);
    view.setUint16(32, 2, true);
    view.setUint16(34, 16, true);
    text(36, 'data');
    view.setUint32(40, samples.length * 2, true);
    for (let i = 0; i < samples.length; i++) {
      view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
    }
    return new Uint8Array(view.buffer);
  }

  /** Convertit l'enregistrement du navigateur en WAV 16 kHz mono, le format que lit Whisper. */
  async function toWav(blob) {
    const decoder = new AudioContext();
    try {
      const decoded = await decoder.decodeAudioData(await blob.arrayBuffer());
      const offline = new OfflineAudioContext(1, Math.ceil(decoded.duration * 16000), 16000);
      const node = offline.createBufferSource();
      node.buffer = decoded;
      node.connect(offline.destination);
      node.start();
      const rendered = await offline.startRendering();
      return wavBytes(rendered.getChannelData(0), 16000);
    } finally {
      decoder.close();
    }
  }

  async function start(onLimit, { vad = false } = {}) {
    stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: true } });
    chunks = [];
    recorder = new MediaRecorder(stream);
    recorder.ondataavailable = (e) => { if (e.data.size) chunks.push(e.data); };
    recorder.start();
    limit = setTimeout(onLimit, 45000);
    if (vad) {
      try {
        vadCtx = new AudioContext();
        const src = vadCtx.createMediaStreamSource(stream);
        const analyser = vadCtx.createAnalyser();
        analyser.fftSize = 512;
        src.connect(analyser);
        const buf = new Uint8Array(analyser.fftSize);
        let spoke = false;
        let silenceSince = 0;
        const startedAt = performance.now();
        vadTimer = setInterval(() => {
          if (!recorder) return;
          analyser.getByteTimeDomainData(buf);
          let sum = 0;
          for (const v of buf) sum += ((v - 128) / 128) ** 2;
          const rms = Math.sqrt(sum / buf.length);
          if (rms > 0.03) {
            spoke = true;
            silenceSince = 0;
          } else if (spoke && performance.now() - startedAt > 900) {
            if (!silenceSince) silenceSince = performance.now();
            else if (performance.now() - silenceSince > 1500) onLimit();
          }
        }, 120);
      } catch { /* fallback manuel */ }
    }
  }

  function release() {
    clearTimeout(limit);
    clearInterval(vadTimer);
    vadTimer = null;
    if (vadCtx) { try { vadCtx.close(); } catch {} vadCtx = null; }
    if (stream) for (const track of stream.getTracks()) track.stop();
    stream = null;
    recorder = null;
  }

  /** Arrête l'écoute et renvoie le WAV, ou null s'il n'y a rien. */
  function stop() {
    if (!recorder) return Promise.resolve(null);
    const current = recorder;
    return new Promise((resolve, reject) => {
      current.onstop = () => {
        const blob = new Blob(chunks, { type: current.mimeType });
        release();
        if (!blob.size) return resolve(null);
        return toWav(blob).then(resolve, reject);
      };
      current.stop();
    });
  }

  return { start, stop, get recording() { return !!recorder; } };
})();
