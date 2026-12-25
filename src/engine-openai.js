'use strict';
// Connecteur pour un serveur local compatible OpenAI (Basalt, llama.cpp, LM Studio, vLLM…).
// Il parle comme Ollama vers le reste d'ELY : mêmes méthodes, mêmes formes de messages.
// Seul ce fichier connaît le format OpenAI.
const { performance } = require('node:perf_hooks');
const zlib = require('node:zlib');

const config = require('./config');
const { stamp } = require('./bench');
const { EngineError } = require('./engine');
const tools = require('./tools');

const MANAGED = 'Les modèles de ce serveur se gèrent depuis son propre programme.';
const PROCESS_NAMES = ['basalt', 'llama', 'vllm', 'lm-studio', 'lm studio', 'lms', 'koboldcpp'];

// ------------------------------------------------------------------ adresse
function isLocalHost(raw) {
  const host = String(raw || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (!host) return false;
  if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')) return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
  if (v4) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    if (v4.slice(1).some((n) => Number(n) > 255)) return false;
    return a === 127 || a === 10 || (a === 192 && b === 168) || (a === 172 && b >= 16 && b <= 31) || (a === 169 && b === 254);
  }
  if (host.includes(':')) return host === '::1' || /^f[cd][0-9a-f]{2}:/.test(host) || /^fe[89ab][0-9a-f]:/.test(host);
  return false;
}

/** Adresse de base du serveur, sans /v1 final. Refuse tout ce qui n'est pas sur la machine ou le réseau local. */
function normalizeUrl(raw) {
  let text = String(raw || '').trim();
  if (!text) throw new EngineError('Indique l\u2019adresse du serveur, par exemple http://127.0.0.1:8080.');
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(text)) text = 'http://' + text;
  let url;
  try {
    url = new URL(text);
  } catch {
    throw new EngineError('Adresse du serveur non valide.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') throw new EngineError('L\u2019adresse doit commencer par http:// ou https://.');
  if (url.username || url.password) throw new EngineError('N\u2019écris pas d\u2019identifiant dans l\u2019adresse : la clé API a son propre champ.');
  if (!isLocalHost(url.hostname)) {
    throw new EngineError('ELY n\u2019accepte que des serveurs sur ta machine ou ton réseau local (127.0.0.1, localhost, 192.168.x.x…).');
  }
  return (url.origin + url.pathname.replace(/\/+$/, '')).replace(/\/v1$/, '');
}

/** Nom de modèle d'un serveur : texte libre, sans caractère de contrôle. */
function checkModel(name) {
  if (typeof name !== 'string' || !name.trim() || name.length > 200 || /[\u0000-\u001f\u007f]/.test(name)) {
    throw new EngineError('Nom de modèle non valide.');
  }
  return name.trim();
}

// ------------------------------------------------------------------ traduction des messages
function imageUrl(image) {
  const text = String(image || '');
  if (text.startsWith('data:')) return text;
  const type = text.startsWith('/9j/') ? 'image/jpeg' : text.startsWith('UklGR') ? 'image/webp' : text.startsWith('R0lGO') ? 'image/gif' : 'image/png';
  return `data:${type};base64,${text}`;
}

/** Messages au format d'Ollama (outils avec arguments objet, images en base64) vers le format OpenAI. */
function toOpenAIMessages(messages) {
  const out = [];
  let pending = []; // identifiants des appels d'outils qui attendent leur résultat
  let counter = 0;
  for (const m of messages) {
    if (m.role === 'assistant') {
      const message = { role: 'assistant', content: m.content || '' };
      if (m.tool_calls && m.tool_calls.length) {
        pending = [];
        message.tool_calls = m.tool_calls.map((call) => {
          const fn = call.function || {};
          const id = call.id || `call_${++counter}`;
          pending.push(id);
          const args = typeof fn.arguments === 'string' ? fn.arguments : JSON.stringify(fn.arguments || {});
          return { id, type: 'function', function: { name: fn.name, arguments: args } };
        });
      }
      out.push(message);
    } else if (m.role === 'tool') {
      out.push({ role: 'tool', tool_call_id: pending.shift() || `call_${++counter}`, content: m.content || '' });
    } else if (m.role === 'user' && m.images && m.images.length) {
      out.push({
        role: 'user',
        content: [{ type: 'text', text: m.content || '' }, ...m.images.map((image) => ({ type: 'image_url', image_url: { url: imageUrl(image) } }))],
      });
    } else {
      out.push({ role: m.role, content: m.content || '' });
    }
  }
  return out;
}

/** Sépare le texte de réflexion (<think>…</think>) du texte de réponse quand le serveur les mélange. */
class ThinkSplitter {
  constructor() {
    this.inside = false;
    this.buffer = '';
    this.trim = false;
  }

  emit(text, out) {
    if (!text) return;
    if (!this.inside && this.trim) {
      text = text.replace(/^\s+/, '');
      if (!text) return;
      this.trim = false;
    }
    out.push([this.inside ? 'thinking' : 'content', text]);
  }

  push(text) {
    const out = [];
    this.buffer += text;
    for (;;) {
      const tag = this.inside ? '</think>' : '<think>';
      const at = this.buffer.indexOf(tag);
      if (at >= 0) {
        this.emit(this.buffer.slice(0, at), out);
        this.buffer = this.buffer.slice(at + tag.length);
        this.inside = !this.inside;
        this.trim = !this.inside;
        continue;
      }
      // Un début de balise peut être coupé entre deux morceaux : on le garde pour le prochain tour.
      let keep = 0;
      for (let n = Math.min(tag.length - 1, this.buffer.length); n > 0; n--) {
        if (tag.startsWith(this.buffer.slice(-n))) {
          keep = n;
          break;
        }
      }
      this.emit(this.buffer.slice(0, this.buffer.length - keep), out);
      this.buffer = this.buffer.slice(this.buffer.length - keep);
      return out;
    }
  }

  flush() {
    const out = [];
    this.emit(this.buffer, out);
    this.buffer = '';
    return out;
  }
}

// ------------------------------------------------------------------ petite image de test
const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(buffer) {
  let c = 0xffffffff;
  for (const byte of buffer) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([head.subarray(4), data])), 0);
  return Buffer.concat([head, data, crc]);
}
/** Image PNG unie, en base64. Sert à vérifier que le serveur accepte les images. */
function solidPng(size, [r, g, b]) {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header[8] = 8;  // 8 bits par canal
  header[9] = 2;  // RVB
  const row = Buffer.alloc(1 + size * 3);
  for (let x = 0; x < size; x++) row.set([r, g, b], 1 + x * 3);
  const pixels = Buffer.concat(Array.from({ length: size }, () => row));
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', header), pngChunk('IDAT', zlib.deflateSync(pixels)), pngChunk('IEND', Buffer.alloc(0)),
  ]).toString('base64');
}

// ------------------------------------------------------------------ le connecteur
class OpenAICompat {
  constructor({ url, key, model } = {}) {
    this.kind = 'openai';
    this.name = 'Serveur compatible OpenAI';
    this.processNames = PROCESS_NAMES;
    this.key = String(key || '').trim();
    this.defaultModel = String(model || '').trim();
    this.noUsage = false;
    this.process = null;
    this.base = '';
    this.error = '';
    try {
      this.base = normalizeUrl(url);
    } catch (err) {
      this.error = err.message;
    }
    this.profile = this.base ? (config.load('engine-test.json', {})[this.base] || null) : null;
  }

  checkModel(name) {
    return checkModel(name);
  }

  headers() {
    const headers = { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' };
    if (this.key) headers.Authorization = `Bearer ${this.key}`;
    return headers;
  }

  /** Ouvre une requête. Les appels locaux ne passent jamais par un proxy (fetch de Node n'en utilise pas). */
  async open(route, body, { method, timeout = 30000, signal } = {}) {
    if (!this.base) throw new EngineError(this.error || 'Adresse du serveur manquante.');
    const signals = [AbortSignal.timeout(timeout)];
    if (signal) signals.push(signal);
    let response;
    try {
      response = await fetch(this.base + route, {
        method: method || (body === undefined ? 'GET' : 'POST'),
        headers: this.headers(),
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.any(signals),
        redirect: 'error', // une redirection pourrait mener hors du réseau local
      });
    } catch (err) {
      if (signal && signal.aborted) throw err;
      const reason = (err && err.cause && err.cause.code) || (err && err.name === 'TimeoutError' ? 'délai dépassé' : err && err.message);
      throw new EngineError(`Le serveur ${this.base} ne répond pas (${reason}). Est-il lancé ?`);
    }
    if (!response.ok) {
      let message = '';
      try {
        const data = await response.json();
        const error = data.error !== undefined ? data.error : data.detail !== undefined ? data.detail : data.message;
        message = typeof error === 'string' ? error : error && error.message ? error.message : error ? JSON.stringify(error) : '';
      } catch { /* pas de détail */ }
      if (response.status === 401 || response.status === 403) {
        message = 'Le serveur refuse la clé API : vérifie-la dans Réglages → Moteur d\u2019IA.';
      }
      const failure = new EngineError(message || `Erreur du serveur (${response.status}).`);
      failure.status = response.status;
      throw failure;
    }
    return response;
  }

  async json(route, body, options) {
    const response = await this.open(route, body, options);
    const raw = await response.text();
    return raw.trim() ? JSON.parse(raw) : {};
  }

  // ------------------------------------------------------------ état
  /** Texte non vide si le serveur répond (même par une erreur 4xx), null s'il est injoignable. */
  async version() {
    if (!this.base) return null;
    for (const route of ['/v1/models', '/health']) {
      try {
        const response = await fetch(this.base + route, { headers: this.headers(), signal: AbortSignal.timeout(2000), redirect: 'error' });
        if (response.body) await response.body.cancel().catch(() => {});
        if (response.status < 500) return 'API OpenAI';
      } catch { /* essai suivant */ }
    }
    return null;
  }

  async installedModels() {
    let ids = [];
    try {
      const data = await this.json('/v1/models', undefined, { timeout: 4000 });
      ids = (Array.isArray(data) ? data : data.data || data.models || [])
        .map((item) => (typeof item === 'string' ? item : item && (item.id || item.name || item.model)))
        .filter((id) => typeof id === 'string' && id);
    } catch (err) {
      if (err.status === 401 || err.status === 403) throw err;
      // Certains serveurs n'ont pas /v1/models : le nom indiqué dans les réglages suffit.
    }
    if (this.defaultModel) ids = [this.defaultModel, ...ids.filter((id) => id !== this.defaultModel)];
    if (!ids.length) {
      throw new EngineError('Le serveur ne liste pas ses modèles : indique le nom du modèle dans Réglages → Moteur d\u2019IA.');
    }
    const version = this.profile ? this.profile.date : '';
    return ids.map((name) => ({ name, size_gb: 0, size_bytes: 0, digest: `${this.base}|${name}|${version}` }));
  }

  async capabilities() {
    const p = this.profile;
    const caps = ['completion'];
    if (!p || p.tools !== false) caps.push('tools');
    if (p && p.vision) caps.push('vision');
    if (p && p.effort) caps.push('thinking');
    return caps;
  }

  async running() {
    return [];
  }

  // ------------------------------------------------------------ ce qu'ELY ne fait pas pour ce serveur
  async remove() { throw new EngineError(MANAGED); }

  async unload() { /* le serveur décide */ }

  pull() { throw new EngineError(MANAGED); }

  findBinary() { return null; }

  get owned() { return false; }

  start() { throw new EngineError('ELY ne lance pas ce serveur : démarre-le toi-même, puis reviens ici.'); }

  async stop() { /* rien à arrêter */ }

  install() { throw new EngineError(MANAGED); }

  // ------------------------------------------------------------ discussion
  buildRequest(payload, stream) {
    const body = { model: payload.model, messages: toOpenAIMessages(payload.messages), stream };
    const o = payload.options || {};
    if (typeof o.temperature === 'number') body.temperature = o.temperature;
    if (Number.isInteger(o.seed)) body.seed = o.seed;
    if (Number.isInteger(o.num_predict) && o.num_predict > 0) body.max_tokens = o.num_predict;
    if (payload.tools && payload.tools.length) body.tools = payload.tools;
    if (payload.think !== undefined && this.profile && this.profile.effort) {
      body.reasoning_effort = typeof payload.think === 'string' ? payload.think : payload.think ? 'high' : this.profile.effort;
    }
    if (payload.reasoning_effort) body.reasoning_effort = payload.reasoning_effort;
    if (stream && !this.noUsage) body.stream_options = { include_usage: true };
    return body;
  }

  /** Envoie la requête ; si le serveur refuse `stream_options`, recommence sans (et s'en souvient). */
  async openChat(body, signal) {
    try {
      return await this.open('/v1/chat/completions', body, { timeout: 900000, signal });
    } catch (err) {
      if ((err.status === 400 || err.status === 422) && body.stream_options) {
        delete body.stream_options;
        const response = await this.open('/v1/chat/completions', body, { timeout: 900000, signal });
        this.noUsage = true;
        return response;
      }
      throw err;
    }
  }

  chatStream(payload, signal) {
    return this.stream(this.buildRequest(payload, true), signal);
  }

  /** Flux de morceaux au format d'Ollama. `info` reçoit { sse, usage } pour le test de connexion. */
  async* stream(body, signal, info = {}) {
    const response = await this.openChat(body, signal);
    const started = performance.now();
    const calls = new Map();
    const splitter = new ThinkSplitter();
    let usage = null;
    let finish = '';
    let tokens = 0;
    let first = 0;
    let last = 0;
    const touch = (count = 1) => {
      last = performance.now();
      if (!first) first = last;
      tokens += count;
    };
    const pieces = (list) => list.map(([kind, text]) => {
      touch();
      return { message: { role: 'assistant', [kind]: text }, done: false };
    });

    const handle = function* handleEvent(event) {
      if (event.error) {
        const error = event.error;
        throw new EngineError(typeof error === 'string' ? error : error.message || 'Erreur du serveur.');
      }
      if (event.usage) usage = event.usage;
      const choice = event.choices && event.choices[0];
      if (!choice) return;
      const delta = choice.delta || choice.message || {};
      const reasoning = delta.reasoning_content || delta.reasoning || delta.thinking;
      if (typeof reasoning === 'string' && reasoning) yield* pieces([['thinking', reasoning]]);
      if (typeof delta.content === 'string' && delta.content) yield* pieces(splitter.push(delta.content));
      for (const [position, call] of (delta.tool_calls || []).entries()) {
        const index = call.index !== undefined ? call.index : call.id ? `id:${call.id}` : position;
        const entry = calls.get(index) || { id: '', name: '', args: '' };
        calls.set(index, entry);
        if (call.id) entry.id = call.id;
        const fn = call.function || {};
        if (fn.name && !entry.name) entry.name = fn.name;
        if (typeof fn.arguments === 'string') entry.args += fn.arguments;
        else if (fn.arguments && typeof fn.arguments === 'object') entry.args = JSON.stringify(fn.arguments);
        touch();
      }
      if (choice.finish_reason) finish = choice.finish_reason;
    };

    try {
      const type = String(response.headers.get('content-type') || '');
      info.sse = type.includes('text/event-stream');
      if (!info.sse) {
        // Le serveur a répondu d'un bloc malgré stream:true : on traite la réponse comme un seul morceau.
        const event = JSON.parse(await response.text());
        yield* handle(event);
      } else {
        const decoder = new TextDecoder();
        let pending = '';
        let done = false;
        const line = function* readLine(text) {
          if (!text.startsWith('data:')) return;
          const data = text.slice(5).trim();
          if (!data) return;
          if (data === '[DONE]') {
            done = true;
            return;
          }
          let event;
          try {
            event = JSON.parse(data);
          } catch {
            return; // ligne tronquée ou commentaire : on l'ignore
          }
          yield* handle(event);
        };
        for await (const chunk of response.body) {
          pending += decoder.decode(chunk, { stream: true });
          let cut;
          while ((cut = pending.indexOf('\n')) >= 0) {
            const text = pending.slice(0, cut).replace(/\r$/, '');
            pending = pending.slice(cut + 1);
            yield* line(text);
            if (done) break;
          }
          if (done) break;
        }
        if (!done && pending.trim()) yield* line(pending.trim());
      }
    } catch (err) {
      if (err instanceof EngineError || (signal && signal.aborted)) throw err;
      throw new EngineError(`Connexion au serveur interrompue (${err.message}).`);
    }

    yield* pieces(splitter.flush());
    const finished = [...calls.values()].filter((entry) => entry.name).map((entry) => {
      let args = {};
      try {
        const value = JSON.parse(entry.args || '{}');
        if (value && typeof value === 'object' && !Array.isArray(value)) args = value;
      } catch { /* arguments illisibles : outil appelé sans argument */ }
      const call = { function: { name: entry.name, arguments: args } };
      if (entry.id) call.id = entry.id;
      return call;
    });
    if (finished.length) yield { message: { role: 'assistant', content: '', tool_calls: finished }, done: false };

    info.usage = !!(usage && usage.completion_tokens);
    const total = usage && usage.completion_tokens ? usage.completion_tokens : tokens;
    const span = last - first;
    const duration = span > 0 && total > 1 ? (span * total) / (total - 1) : Math.max(performance.now() - started, 0.001);
    yield {
      message: { role: 'assistant', content: '' }, done: true, done_reason: finish || 'stop',
      eval_count: total, eval_duration: Math.round(duration * 1e6),
      prompt_eval_count: usage && usage.prompt_tokens ? usage.prompt_tokens : Math.ceil(JSON.stringify(body.messages).length / 3.5),
      load_duration: 0,
    };
  }

  /** Réponse complète (utilisée par le test d'un modèle). */
  async chat(payload, signal) {
    const content = [];
    const thinking = [];
    const calls = [];
    let final = {};
    for await (const chunk of this.stream(this.buildRequest(payload, true), signal)) {
      const message = chunk.message || {};
      if (message.content) content.push(message.content);
      if (message.thinking) thinking.push(message.thinking);
      if (message.tool_calls) calls.push(...message.tool_calls);
      if (chunk.done) final = chunk;
    }
    const message = { role: 'assistant', content: content.join('') };
    if (thinking.length) message.thinking = thinking.join('');
    if (calls.length) message.tool_calls = calls;
    return { ...final, message };
  }

  // ------------------------------------------------------------ test de connexion
  /**
   * Vérifie ce que le serveur sait faire. `report(steps)` reçoit la liste à jour après chaque étape.
   * Chaque étape : { id, label, status: 'run' | 'ok' | 'warn' | 'fail', detail }.
   */
  async probe({ report = () => {}, signal } = {}) {
    const steps = [];
    const profile = { base: this.base, date: stamp(), models: [], stream: null, tools: null, vision: null, effort: '' };
    const step = (id, label) => {
      const item = { id, label, status: 'run', detail: '' };
      steps.push(item);
      report(steps);
      return (status, detail = '') => {
        Object.assign(item, { status, detail });
        report(steps);
        return status;
      };
    };
    const finish = () => {
      if (this.base && !signal.aborted) {
        const all = config.load('engine-test.json', {});
        all[this.base] = profile;
        config.save('engine-test.json', all);
        this.profile = profile;
      }
      return { steps, profile };
    };
    signal = signal || new AbortController().signal;

    // 1. Le serveur répond-il ?
    let done = step('reach', 'Serveur joint');
    if (!this.base) {
      done('fail', this.error);
      return finish();
    }
    if (!(await this.version())) {
      done('fail', `Rien ne répond sur ${this.base}. Lance le serveur (par exemple « bin/basalt serve ») puis réessaie.`);
      return finish();
    }
    done('ok', this.base);

    // 2. La liste des modèles
    done = step('models', 'Liste des modèles');
    try {
      const data = await this.json('/v1/models', undefined, { timeout: 8000, signal });
      profile.models = (Array.isArray(data) ? data : data.data || data.models || [])
        .map((item) => (typeof item === 'string' ? item : item && (item.id || item.name || item.model))).filter(Boolean);
      done(profile.models.length ? 'ok' : 'warn', profile.models.length ? profile.models.slice(0, 4).join(', ') : 'Liste vide : indique le nom du modèle dans les réglages.');
    } catch (err) {
      if (err.status === 401 || err.status === 403) {
        done('fail', err.message);
        return finish();
      }
      done('warn', 'Le serveur n\u2019expose pas /v1/models : indique le nom du modèle dans les réglages.');
    }
    const model = this.defaultModel || profile.models[0] || 'default';
    const ask = (messages, extra = {}) => ({ model, messages, temperature: 0, ...extra });

    // 3. Réponse en continu
    done = step('stream', 'Réponse en continu');
    try {
      const info = {};
      let seen = 0;
      let final = {};
      for await (const chunk of this.stream({ ...ask([{ role: 'user', content: 'Réponds par un seul mot : bonjour.' }], { max_tokens: 64, stream: true, stream_options: this.noUsage ? undefined : { include_usage: true } }) }, signal, info)) {
        if (chunk.message && (chunk.message.content || chunk.message.thinking)) seen += 1;
        if (chunk.done) final = chunk;
      }
      profile.stream = !!info.sse;
      const speed = final.eval_duration ? Math.round((final.eval_count / (final.eval_duration / 1e9)) * 10) / 10 : 0;
      if (!seen) done('warn', 'Le serveur a répondu sans texte. Essaie avec un autre modèle.');
      else if (info.sse) done('ok', `Oui${speed ? ` · environ ${speed} tokens/s` : ''}`);
      else done('warn', 'Le serveur répond d\u2019un bloc : ça marche, mais le texte apparaît d\u2019un coup.');
    } catch (err) {
      if (signal.aborted) throw err;
      done('fail', err.message);
      return finish();
    }

    // 4. Appel d'outils
    done = step('tools', 'Appel d\u2019outils');
    try {
      const definition = tools.DEFINITIONS.filter((tool) => tool.function.name === 'current_time');
      const calls = [];
      for await (const chunk of this.stream(ask([{ role: 'user', content: 'Quelle heure est-il ? Utilise l\u2019outil current_time.' }],
        { tools: definition, max_tokens: 1024, stream: true }), signal)) {
        if (chunk.message && chunk.message.tool_calls) calls.push(...chunk.message.tool_calls);
      }
      if (calls.length) {
        profile.tools = true;
        done('ok', `Le modèle a appelé « ${calls[0].function.name} »`);
      } else {
        done('warn', 'Le modèle a répondu en texte au lieu d\u2019appeler l\u2019outil. L\u2019agent ne pourra rien faire si le serveur ne convertit pas les appels d\u2019outils.');
      }
    } catch (err) {
      if (signal.aborted) throw err;
      if (err.status >= 400 && err.status < 500) {
        profile.tools = false;
        done('fail', `Le serveur refuse les outils : ${err.message} Bunny pourra seulement discuter.`);
      } else {
        done('warn', err.message);
      }
    }

    // 5. Lecture d'images
    done = step('vision', 'Lecture d\u2019images');
    try {
      const image = { type: 'image_url', image_url: { url: `data:image/png;base64,${solidPng(128, [220, 30, 30])}` } };
      const text = [];
      for await (const chunk of this.stream(ask([{ role: 'user', content: [image, { type: 'text', text: 'Quelle est la couleur de cette image ? Réponds par un seul mot.' }] }],
        { max_tokens: 512, stream: true }), signal)) {
        if (chunk.message && chunk.message.content) text.push(chunk.message.content);
      }
      const answer = text.join('').trim();
      if (/rouge|red/i.test(answer)) {
        profile.vision = true;
        done('ok', `Le modèle a vu l\u2019image (réponse : « ${answer.slice(0, 40)} »)`);
      } else {
        profile.vision = null;
        done('warn', answer ? `Image acceptée, mais réponse inattendue : « ${answer.slice(0, 60)} »` : 'Image acceptée, mais le modèle n\u2019a pas répondu.');
      }
    } catch (err) {
      if (signal.aborted) throw err;
      profile.vision = false;
      done('fail', `Ce modèle ne lit pas les images : ${err.message}`);
    }

    // 6. Réglage de la réflexion
    done = step('effort', 'Réglage de la réflexion');
    for (const value of ['off', 'low']) {
      try {
        for await (const chunk of this.stream(ask([{ role: 'user', content: 'Dis ok.' }], { max_tokens: 16, stream: true, reasoning_effort: value }), signal)) {
          if (chunk.done) break;
        }
        profile.effort = value;
        break;
      } catch (err) {
        if (signal.aborted) throw err;
        if (!(err.status >= 400 && err.status < 500)) break;
      }
    }
    if (profile.effort) done('ok', 'Le serveur accepte le réglage « reasoning_effort ».');
    else done('warn', 'Pas de réglage de la réflexion : le bouton correspondant sera masqué.');
    return finish();
  }
}

module.exports = { OpenAICompat, normalizeUrl, isLocalHost, checkModel, toOpenAIMessages, ThinkSplitter, solidPng, PROCESS_NAMES };
