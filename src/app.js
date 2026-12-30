'use strict';
// Le contrôleur d'ELY : l'état de l'application et toutes les actions que l'interface peut demander.
// Il ne dépend pas d'Electron : la fenêtre lui fournit `host` (envoi d'événements, boîtes de dialogue).
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { Agent, contextSize, restore } = require('./agent');
const bench = require('./bench');
const chats = require('./chats');
const companion = require('./companion');
const config = require('./config');
const desktop = require('./desktop');
const { Ollama, EngineError, checkName } = require('./engine');
const { Jobs } = require('./jobs');
const { OpenAICompat, normalizeUrl, checkModel } = require('./engine-openai');
const evaluate = require('./evaluate');
const extensions = require('./extensions');
const hardware = require('./hardware');
const localModels = require('./local-models');
const memory = require('./memory');
const modules = require('./modules');
const { Monitor } = require('./monitor');
const pythonEnv = require('./python-env');
const { worker } = require('./python-worker');
const { native } = require('./native');
const recommend = require('./recommend');
const scheduler = require('./scheduler');
const tools = require('./tools');
const voice = require('./voice');
const web = require('./web');
const pkg = require('../package.json');

const APPROVAL_TIMEOUT = 600000;
const LOG_LIMIT = 200;
const CONTEXT_SIZES = [0, 4096, 8192, 16384, 32768, 65536, 131072, 262144];
const ACCENTS = ['lime', 'carrot', 'violet', 'cyan'];
const MAX_FOLDERS = 20;

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}

/** Déplace un fichier ou un dossier, même d'un disque à un autre. */
function moveEntry(from, to) {
  try {
    fs.renameSync(from, to);
  } catch (err) {
    if (err.code !== 'EXDEV') throw err;
    fs.cpSync(from, to, { recursive: true, verbatimSymlinks: true, errorOnExist: true });
    fs.rmSync(from, { recursive: true, force: true });
  }
}

class App {
  /**
   * @param {object} options
   * @param {Ollama} [options.engine]
   * @param {object} [options.host] send(channel, payload), openExternal(url), openPath(path),
   *                                 chooseFolder(defaultPath, title), saveText(name, text)
   */
  constructor({ engine, host, webOptions } = {}) {
    this.ollama = engine || new Ollama();
    this.host = host || {};
    this.settings = config.loadSettings();
    this.engine = this.makeEngine();
    const saved = config.load('benchmark.json', {});
    this.hardware = saved.hardware || null;
    this.bench = saved.bench || null;
    this.results = config.load('results.json', {});
    this.benchJob = { running: false, step: '', percent: 0, error: '' };
    this.evalJob = { running: false, model: '', step: '', error: '' };
    this.engineTest = { running: false, done: false, steps: [], error: '' };
    this.engineTestController = null;
    this.pulls = new Map();
    this.moduleJobs = new Map();
    this.localImportJob = { running: false, done: false, name: '', step: '', error: '' };
    this.localImportController = null;
    this.capabilityCache = new Map();
    this.agent = new Agent(this.engine);
    this.web = new web.Web(() => this.settings, webOptions);
    this.jobs = new Jobs({ onChange: () => this.emit('chat', { type: 'jobs', jobs: this.jobs.list() }) });
    this.chat = null;           // { controller } pendant une réponse
    this.approvals = new Map(); // id -> decide(allow)
    this.undo = new Map();      // id d'outil -> état du fichier avant modification
    this.evalController = null;
    this.monitor = new Monitor();
    this.monitorBusy = null;
    this.processCache = { time: 0, value: [] };
    this.engineCache = { time: 0, value: { loaded: [] } };
    this.resetSnapshot = null;
    this.previousMessages = null;
    this.previousUndo = null;
    this.previousSeen = null;
    // Ce que les fenêtres affichent : une fenêtre ouverte après coup retrouve la conversation en cours.
    this.chatId = chats.newId();
    this.previousChatId = null;
    this.log = [];
    this.logAnswer = null;
    this.previousLog = null;
    this.companion = companion.load();
    this.voiceJobs = new Set();
    this.schedulerTimer = null;
    // Le matériel est détecté dès le départ : les conseils existent avant le premier benchmark.
    this.detected = null;
    this.detecting = hardware.detect().then((hw) => { this.detected = hw; return hw; }).catch(() => null);
  }

  emit(channel, payload) {
    try {
      if (this.host.send) this.host.send(channel, payload);
    } catch { /* fenêtre fermée */ }
  }

  /** Le moteur choisi dans les réglages : Ollama, ou un serveur compatible OpenAI. */
  makeEngine(settings = this.settings) {
    if (settings.engine === 'openai') return new OpenAICompat({ url: settings.engine_url, key: settings.engine_key, model: settings.engine_model });
    return this.ollama;
  }

  useEngine() {
    this.engine = this.makeEngine();
    this.agent.engine = this.engine;
    this.capabilityCache.clear();
    this.engineCache = { time: 0, value: { loaded: [] } };
    this.processCache = { time: 0, value: [] };
  }

  /** Réglages montrés à l'interface : la clé API ne quitte jamais ce processus. */
  publicSettings(settings = this.settings) {
    return { ...settings, engine_key: '', engine_key_set: !!settings.engine_key, web_key: '', web_key_set: !!settings.web_key };
  }

  busy() {
    return !!this.chat || this.benchJob.running || this.evalJob.running || this.engineTest.running
      || this.localImportJob.running
      || [...this.pulls.values()].some((p) => !p.done)
      || [...this.moduleJobs.values()].some((j) => !j.done);
  }

  // ---------------------------------------------------------------- modèles
  async capabilities(name, digest = '') {
    const cached = this.capabilityCache.get(name);
    if (cached && cached.digest === digest) return cached.caps;
    const caps = await this.engine.capabilities(name);
    this.capabilityCache.set(name, { digest, caps });
    return caps;
  }

  async findInstalled(name) {
    const found = name && (await this.engine.installedModels()).find((m) => m.name === name);
    if (!found) throw new EngineError('Ce modèle n\u2019est pas installé.');
    return found;
  }

  /** Le matériel déjà connu : le redétecter à chaque message est lent (PowerShell sous Windows). */
  async machine() {
    return this.hardware || this.detected || await this.detecting || hardware.detect();
  }

  async numCtxFor(model) {
    const hw = await this.machine();
    const [gpu, cpu] = recommend.budgets(hw);
    // Avec un serveur externe, la vraie taille du contexte est réglée dans le serveur : on se fie au réglage d'ELY.
    if (this.engine.kind === 'openai') return this.settings.num_ctx || 32768;
    return contextSize(this.settings.num_ctx, Math.max(gpu, cpu) - (model.size_gb * 1.1 + 0.8));
  }

  // ---------------------------------------------------------------- travaux de fond
  startBenchmark() {
    if (this.benchJob.running) return;
    this.benchJob = { running: true, step: 'Démarrage', percent: 0, error: '' };
    (async () => {
      try {
        const progress = (step, percent) => Object.assign(this.benchJob, { step, percent });
        const { hardware: hw, bench: measures } = await bench.run(progress);
        this.hardware = hw;
        this.bench = measures;
        config.save('benchmark.json', { hardware: hw, bench: measures });
      } catch (err) {
        this.benchJob.error = err.message;
      } finally {
        this.benchJob.running = false;
      }
    })();
  }

  startPull(tag) {
    if (this.engine.kind !== 'ollama') throw new EngineError('Les modèles de ce serveur se gèrent depuis son propre programme.');
    checkName(tag);
    const current = this.pulls.get(tag);
    if (current && !current.done) return;
    const controller = new AbortController();
    const job = { status: 'Préparation', completed: 0, total: 0, done: false, error: '', controller };
    this.pulls.set(tag, job);
    (async () => {
      const layers = new Map();
      try {
        for await (const item of this.engine.pull(tag, controller.signal)) {
          job.status = item.status || job.status;
          if (item.digest && item.total) {
            layers.set(item.digest, [item.completed || 0, item.total]);
            job.completed = [...layers.values()].reduce((s, l) => s + l[0], 0);
            job.total = [...layers.values()].reduce((s, l) => s + l[1], 0);
          }
        }
        if (controller.signal.aborted) {
          job.status = 'Annulé';
        } else {
          if (job.status !== 'success') throw new EngineError('Le téléchargement s\u2019est interrompu. Relance-le pour reprendre.');
          this.capabilityCache.delete(tag);
          if (!this.settings.model) this.updateSettings({ model: tag });
        }
      } catch (err) {
        if (controller.signal.aborted) job.status = 'Annulé';
        else job.error = err.message;
      } finally {
        job.done = true;
      }
    })();
  }

  cancelPull(tag) {
    const job = this.pulls.get(tag);
    if (job && !job.done) job.controller.abort();
  }

  async deleteModel(tag) {
    if (this.engine.kind !== 'ollama') throw new EngineError('Les modèles de ce serveur se gèrent depuis son propre programme.');
    if (this.chat || this.evalJob.running) throw new EngineError('Attends la fin de la tâche en cours.');
    await this.engine.remove(tag);
    this.results = Object.fromEntries(Object.entries(this.results).filter(([name]) => name !== tag));
    config.save('results.json', this.results);
    this.capabilityCache.delete(tag);
    if (this.settings.model === tag) this.updateSettings({ model: '' });
  }

  async startEvaluation(tag) {
    const model = await this.findInstalled(tag);
    if (this.evalJob.running || this.chat) throw new EngineError('Attends la fin de la tâche en cours.');
    const controller = new AbortController();
    this.evalController = controller;
    this.evalJob = { running: true, model: tag, step: 'Démarrage', error: '' };
    (async () => {
      try {
        const caps = await this.capabilities(tag, model.digest);
        const result = await evaluate.evaluate(this.engine, tag, caps, {
          numCtx: 8192, signal: controller.signal, progress: (text) => { this.evalJob.step = text; },
        });
        this.results = { ...this.results, [tag]: result };
        config.save('results.json', this.results);
      } catch (err) {
        this.evalJob.error = controller.signal.aborted ? 'Test annulé.' : err.message;
      } finally {
        this.evalJob.running = false;
        this.evalController = null;
      }
    })();
  }

  cancelEvaluation() {
    if (this.evalController) this.evalController.abort();
  }

  // ---------------------------------------------------------------- réglages
  updateSettings(changes) {
    changes = changes && typeof changes === 'object' ? changes : {};
    const next = { ...this.settings };
    if ('workspace' in changes) {
      const wanted = String(changes.workspace || '').trim();
      if (!wanted) throw new EngineError('Indique un dossier de travail.');
      try {
        next.workspace = new tools.Workspace(wanted).root;
      } catch (err) {
        throw new EngineError(`Dossier non utilisable : ${err.message}`);
      }
    }
    if ('num_ctx' in changes) {
      if (!CONTEXT_SIZES.includes(changes.num_ctx)) throw new EngineError('Taille de contexte non prévue.');
      next.num_ctx = changes.num_ctx;
    }
    if ('temperature' in changes) {
      const value = Number(changes.temperature);
      if (!Number.isFinite(value) || value < 0 || value > 1.5) throw new EngineError('Température entre 0 et 1,5.');
      next.temperature = Math.round(value * 20) / 20;
    }
    const engineKeys = ['engine', 'engine_url', 'engine_key', 'engine_model'];
    const engineTouched = engineKeys.some((key) => key in changes);
    if (engineTouched && this.busy()) throw new EngineError('Attends la fin de la tâche en cours avant de changer de moteur.');
    if ('engine' in changes) {
      if (!config.ENGINES.includes(changes.engine)) throw new EngineError('Moteur inconnu.');
      next.engine = changes.engine;
    }
    if ('engine_url' in changes) {
      const text = String(changes.engine_url || '').trim();
      if (text.length > 300) throw new EngineError('Adresse trop longue.');
      next.engine_url = text ? normalizeUrl(text) : '';
    }
    if ('engine_key' in changes) {
      const key = String(changes.engine_key || '').trim();
      if (key.length > 500 || /[\r\n\u0000]/.test(key)) throw new EngineError('Clé API non valide.');
      next.engine_key = key;
    }
    if ('engine_model' in changes) {
      const name = String(changes.engine_model || '').trim();
      next.engine_model = name ? checkModel(name) : '';
    }
    if (engineTouched && next.engine === 'openai') normalizeUrl(next.engine_url);
    if (next.engine !== this.settings.engine && !('model' in changes)) next.model = '';
    if ('web' in changes) next.web = !!changes.web;
    if ('web_provider' in changes) {
      if (!web.PROVIDERS.includes(changes.web_provider)) throw new EngineError('Service de recherche inconnu.');
      next.web_provider = changes.web_provider;
    }
    if ('web_url' in changes) {
      const text = String(changes.web_url || '').trim();
      next.web_url = text ? web.searxngUrl(text) : '';
    }
    if ('web_key' in changes) {
      const key = String(changes.web_key || '').trim();
      if (key.length > 500 || !/^[\x21-\x7e]*$/.test(key)) throw new EngineError('Clé API non valide.');
      next.web_key = key;
    }
    if (config.SHELLS.includes(changes.shell)) next.shell = changes.shell;
    if (config.STEPS.includes(changes.max_steps)) next.max_steps = changes.max_steps;
    if ('think' in changes) next.think = !!changes.think;
    if (['general', 'code', 'rapide'].includes(changes.usage)) next.usage = changes.usage;
    if (['ask', 'auto', 'all'].includes(changes.policy)) next.policy = changes.policy;
    if (ACCENTS.includes(changes.accent)) next.accent = changes.accent;
    if (['comfort', 'compact'].includes(changes.density)) next.density = changes.density;
    if ('animations' in changes) next.animations = !!changes.animations;
    if ('sounds' in changes) next.sounds = !!changes.sounds;
    if ('universal_tools' in changes) next.universal_tools = !!changes.universal_tools;
    if ('model' in changes) next.model = changes.model ? (next.engine === 'openai' ? checkModel(changes.model) : checkName(changes.model)) : '';
    if ('companion_model' in changes) next.companion_model = changes.companion_model ? (next.engine === 'openai' ? checkModel(changes.companion_model) : checkName(changes.companion_model)) : '';
    this.settings = next;
    config.save('settings.json', next);
    if (engineTouched) this.useEngine();
    if ('animations' in changes || 'sounds' in changes) this.emit('companion', this.companionView());
    return next;
  }

  // ---------------------------------------------------------------- dossiers autorisés
  // Ils ne s'ajoutent que par la boîte de dialogue du système : l'interface ne peut pas en inventer.
  saveFolders(folders) {
    this.settings = { ...this.settings, folders };
    config.save('settings.json', this.settings);
    return { settings: this.publicSettings() };
  }

  async addFolder() {
    if (!this.host.chooseFolder) throw new EngineError('Choix du dossier indisponible.');
    const chosen = await this.host.chooseFolder(undefined, 'Ajouter un dossier que Bunny peut lire');
    if (!chosen) return { settings: this.publicSettings() };
    let folder;
    try {
      folder = tools.checkFolder(chosen, false);
    } catch (err) {
      throw new EngineError(err.message);
    }
    if (this.settings.folders.some((f) => f.path === folder)) throw new EngineError('Ce dossier est déjà dans la liste.');
    if (this.settings.folders.length >= MAX_FOLDERS) throw new EngineError(`Pas plus de ${MAX_FOLDERS} dossiers.`);
    // Toujours ajouté en lecture seule : la modification se choisit ensuite.
    return this.saveFolders([...this.settings.folders, { path: folder, write: false }]);
  }

  setFolder(folder, write) {
    if (!this.settings.folders.some((f) => f.path === folder)) throw new EngineError('Ce dossier n\u2019est pas dans la liste.');
    if (write === true) {
      try {
        tools.checkFolder(folder, true);
      } catch (err) {
        throw new EngineError(err.message);
      }
    }
    return this.saveFolders(this.settings.folders.map((f) => (f.path === folder ? { path: folder, write: write === true } : f)));
  }

  removeFolder(folder) {
    return this.saveFolders(this.settings.folders.filter((f) => f.path !== folder));
  }

  /**
   * Dit si l'agent doit attendre l'accord de l'utilisateur pour cet outil :
   * false, true, ou un texte (accord demandé, avec la raison à afficher).
   */
  needsApproval(name, extra, request, { access = null, open = null } = {}) {
    const policy = this.settings.policy;
    const seen = this.agent.seen;
    if (web.NAMES.includes(name)) {
      if (!request) return false; // accès web coupé : l'outil n'existe pas, rien ne partira
      // Une adresse ou une recherche peut emporter des données : après une lecture, tout est montré.
      if (seen.local) return 'Bunny a lu des données de ton ordinateur : vérifie ce qui va partir sur internet.';
      if (policy === 'all' || seen.sites.has(request.site)) return false;
      const rest = request.name === 'web_search' ? 'les recherches suivantes' : 'les autres pages de ce site';
      return `Si tu autorises, ${rest} passeront sans redemander dans cette conversation, tant que Bunny n\u2019a lu aucune donnée de ton ordinateur.`;
    }
    const custom = !!extra && extra.has(name);
    const afterWeb = 'Une page web a été lue dans cette conversation : vérifie bien avant d\u2019accepter.';
    // Hors des dossiers autorisés, la lecture elle-même demande l'accord, quelle que soit la politique.
    if (access && access.zone === 'outside') {
      if (tools.granted(seen.paths, access)) return false;
      if (seen.web) return afterWeb;
      if (tools.isBroad(access.target)) return 'Hors des dossiers autorisés. C\u2019est un dossier très large : Bunny redemandera à chaque fois.';
      const after = {
        read_file: 'relire ce fichier', list_files: 'relire la liste de ce dossier',
        find_files: 'voir les noms de tout ce que contient ce dossier, sous-dossiers compris,',
        search_files: 'lire tous les fichiers de ce dossier et de ses sous-dossiers',
      }[name];
      return `Hors des dossiers autorisés. Si tu autorises, Bunny pourra ${after} sans redemander dans cette conversation.`;
    }
    // Une adresse peut emporter des données, comme pour le web.
    if (open && open.url && seen.local) return 'Bunny a lu des données de ton ordinateur : vérifie l\u2019adresse avant qu\u2019elle parte.';
    // Une page web peut contenir des consignes cachées : après en avoir lu une, rien de sensible sans toi.
    const isDesktopSensitive = desktop.SENSITIVE.includes(name);
    const isSensitive = tools.SENSITIVE.includes(name) || isDesktopSensitive || scheduler.SENSITIVE.includes(name) || memory.SENSITIVE.includes(name);
    if (seen.web && (custom || isSensitive)) {
      return afterWeb;
    }
    // Budget de confiance bureau (ex. 10 actions enchaînées sans redemander après autorisation).
    if (isDesktopSensitive && seen.desktopBudget > 0) {
      seen.desktopBudget -= 1;
      return false;
    }
    // Outil ajouté par l'utilisateur : accord demandé, sauf s'il a écrit « "accord": false » dans son fichier.
    if (custom) return policy !== 'all' && extra.confirms(name);
    if (!isSensitive) return false;
    if (policy === 'all') return false;
    // « Écritures automatiques » ne vaut que pour l'atelier.
    if (policy === 'auto' && (name === 'write_file' || name === 'edit_file')) {
      return access && access.zone === 'folder' ? 'Ce dossier n\u2019est pas l\u2019atelier : y écrire demande toujours ton accord.' : false;
    }
    return true;
  }

  // ---------------------------------------------------------------- état
  async state() {
    const version = await this.engine.version();
    const external = this.engine.kind === 'openai';
    const engine = {
      kind: this.engine.kind, name: this.engine.name, managed: !external,
      running: version !== null, version, installed: external || version !== null || !!this.engine.findBinary(),
      owned: this.engine.owned, url: this.engine.base,
    };
    if (external && this.engine.error) engine.error = this.engine.error;
    const installed = [];
    if (version) {
      try {
        for (const model of await this.engine.installedModels()) {
          const caps = await this.capabilities(model.name, model.digest);
          installed.push({ name: model.name, size_gb: model.size_gb, tools: caps.includes('tools'), thinking: caps.includes('thinking'), vision: caps.includes('vision'), result: this.results[model.name] || null });
        }
      } catch (err) {
        engine.error = err.message;
      }
    }
    const hw = this.hardware || this.detected;
    let advice = null;
    if (hw) {
      advice = recommend.recommend(hw, this.bench, this.settings.usage);
      advice.summary = recommend.machineSummary(hw);
      advice.estimated = !this.bench;
    }
    const pulls = {};
    for (const [tag, p] of this.pulls) pulls[tag] = { status: p.status, completed: p.completed, total: p.total, done: p.done, error: p.error };
    const moduleJobs = this.moduleJobsSnapshot();
    return {
      version: pkg.version,
      engine, hardware: hw, bench: this.bench, benchmarked: !!this.bench, advice, installed, pulls,
      local_models: localModels.withAvailability(),
      local_import: this.localImportJob,
      module_jobs: moduleJobs,
      bench_job: this.benchJob, eval_job: this.evalJob,
      schedules: scheduler.load(),
      settings: this.publicSettings(), chat_busy: !!this.chat, engine_test: this.engineTest,
      catalog_date: recommend.loadCatalog().checked,
      jobs: this.jobs.list(),
      platform: process.platform,
    };
  }

  /** Un point de mesure pour la page « Ma machine ». */
  async tick() {
    if (this.monitorBusy) return this.monitorBusy;
    this.monitorBusy = (async () => {
      try {
        const now = Date.now();
        const sample = await this.monitor.sample();
        if (now - this.processCache.time > 3000) {
          this.processCache = { time: now, value: await this.monitor.processes(this.engine.processNames) };
        }
        if (now - this.engineCache.time > 3000) {
          let loaded = [];
          try {
            loaded = (await this.engine.running()).map((m) => ({
              name: m.model || m.name, size_gb: Math.round((m.size || 0) / 1e8) / 10,
              vram_gb: Math.round((m.size_vram || 0) / 1e8) / 10, expires_at: m.expires_at || null,
            }));
          } catch { /* moteur arrêté */ }
          this.engineCache = { time: now, value: { loaded } };
        }
        const serve = this.engine.kind === 'ollama'
          ? this.processCache.value.find((p) => p.name.endsWith('serve'))
          : [...this.processCache.value].sort((a, b) => (b.uptime_s || 0) - (a.uptime_s || 0))[0];
        return {
          sample, processes: this.processCache.value, loaded: this.engineCache.value.loaded,
          engine_uptime_s: serve && serve.uptime_s !== undefined ? serve.uptime_s : null,
          disk_free_gb: Math.round(hardware.diskFreeGb(hardware.modelsDir()) * 10) / 10,
        };
      } finally {
        this.monitorBusy = null;
      }
    })();
    return this.monitorBusy;
  }

  // ---------------------------------------------------------------- journal affiché
  record(event) {
    const add = (item) => {
      this.log.push({ ts: Date.now(), ...item });
      while (this.log.length > LOG_LIMIT) this.log.shift();
      return this.log[this.log.length - 1];
    };
    const tool = () => this.log.find((item) => item.kind === 'tool' && item.id === event.id);
    switch (event.type) {
      case 'user':
        this.logAnswer = null;
        add({ kind: 'user', text: event.text });
        break;
      case 'token':
        if (!this.logAnswer) this.logAnswer = add({ kind: 'agent', text: '' });
        this.logAnswer.text += event.text;
        break;
      case 'thinking':
        this.logAnswer = null;
        break;
      case 'tool':
        this.logAnswer = null;
        add({
          kind: 'tool', id: event.id, name: event.name, args: event.args, command: event.command || '', target: event.target || '', reason: event.reason || '',
          status: event.needs_approval ? 'pending' : 'running', result: null, undoable: false,
        });
        break;
      case 'tool_result': {
        const item = tool();
        if (item) {
          Object.assign(item, { result: String(event.result).slice(0, 20001), status: event.status, undoable: !!event.undoable });
          if (event.image) item.image = event.image;
        }
        break;
      }
      case 'notice':
        this.logAnswer = null;
        add({ kind: 'notice', text: event.text });
        break;
      case 'end':
        this.logAnswer = null;
        for (const item of this.log) {
          if (item.kind === 'tool' && (item.status === 'pending' || item.status === 'running')) {
            Object.assign(item, { status: 'refused', result: item.result || 'Annulé.' });
          }
        }
        this.saveCurrentChat();
        break;
      case 'done':
      case 'stopped':
        this.logAnswer = null;
        break;
      default:
        break;
    }
  }

  saveCurrentChat() {
    if (!this.log.length && !this.agent.messages.length) return null;
    try {
      return chats.saveChat({
        id: this.chatId,
        model: this.settings.model,
        messages: this.agent.messages,
        log: this.log,
        seen: this.agent.seen,
      });
    } catch {
      return null;
    }
  }

  loadSavedChat(id) {
    if (this.chat) throw new EngineError('Arrête d\u2019abord la réponse en cours.');
    const saved = chats.loadChat(id);
    if (!saved) throw new EngineError('Conversation introuvable.');
    this.saveCurrentChat();
    this.chatId = saved.id;
    this.agent.reset();
    this.agent.messages = Array.isArray(saved.messages) ? saved.messages : [];
    if (saved.seen) {
      this.agent.seen.web = !!saved.seen.web;
      this.agent.seen.local = !!saved.seen.local;
      this.agent.seen.sites = new Set(Array.isArray(saved.seen.sites) ? saved.seen.sites : []);
    }
    this.undo.clear();
    this.log = Array.isArray(saved.log) ? saved.log : [];
    this.logAnswer = null;
    this.emit('chat', { type: 'load', source: 'main', chat_id: this.chatId });
    return this.transcript();
  }

  transcript() {
    return { items: this.log.filter((item) => item.kind !== 'agent' || item.text.trim()), busy: !!this.chat, chat_id: this.chatId };
  }

  // ---------------------------------------------------------------- conversation
  /** `source` : la fenêtre qui envoie (« main » ou « companion »), pour que l'autre affiche aussi le message. */
  async sendMessage(text, source, { captureScreen = false } = {}) {
    text = String(text || '').trim();
    if (!text && !captureScreen) throw new EngineError('Message vide.');
    if (!text && captureScreen) text = 'Regarde mon écran et aide-moi avec ce qui est affiché.';
    if (text.length > 20000) throw new EngineError('Message trop long.');
    if (this.chat) throw new EngineError('Une réponse est déjà en cours.');
    if (this.evalJob.running || this.engineTest.running) throw new EngineError('Un test est en cours, patiente un instant.');
    // Depuis le bureau, la fenêtre principale n'a peut-être jamais choisi de modèle.
    if (source === 'companion' && !this.settings.model && !this.settings.companion_model) {
      const [first] = await this.engine.installedModels();
      if (first) this.updateSettings({ model: first.name });
    }
    let model;
    if (source === 'companion' && this.settings.companion_model) {
      try {
        model = await this.findInstalled(this.settings.companion_model);
      } catch {
        model = await this.findInstalled(this.settings.model);
      }
    } else {
      model = await this.findInstalled(this.settings.model);
    }
    const caps = await this.capabilities(model.name, model.digest);
    let images = null;
    let promptText = text;
    if (captureScreen) {
      const shot = await desktop.captureScreen({ host: this.host });
      if (caps.includes('vision')) {
        images = [shot.base64];
      } else {
        const ocr = await desktop.tryOcr(shot.path);
        promptText = ocr
          ? `${text}\n\n[Capture d\u2019écran lue par OCR (${shot.width}x${shot.height}) :\n${ocr}\n]`
          : `${text}\n\n[Capture d\u2019écran enregistrée (${shot.width}x${shot.height}) dans ${shot.path}. Ce modèle n\u2019a pas Vision ; installe PaddleOCR dans Modules pour lire le texte à l\u2019écran.]`;
      }
    }
    let workspace;
    try {
      workspace = new tools.Workspace(this.settings.workspace, this.settings.folders);
    } catch (err) {
      throw new EngineError(`Dossier de travail inutilisable : ${err.message}`);
    }
    const numCtx = await this.numCtxFor(model);
    const hw = await this.machine();
    if (this.chat) throw new EngineError('Une réponse est déjà en cours.');

    const controller = new AbortController();
    this.chat = { controller };
    const emit = (event) => {
      this.record(event);
      this.emit('chat', event);
    };
    const persona = source === 'companion' ? companion.persona(this.companion) : '';
    const approve = (id) => {
      let settle;
      const promise = new Promise((resolve) => { settle = resolve; });
      const timer = setTimeout(() => settle(false), APPROVAL_TIMEOUT);
      const decide = (allow) => {
        clearTimeout(timer);
        this.approvals.delete(id);
        settle(allow === true);
      };
      this.approvals.set(id, decide);
      controller.signal.addEventListener('abort', () => decide(false), { once: true });
      return () => promise;
    };

    const extra = extensions.load();
    const displayUser = captureScreen ? `${text} (capture d\u2019écran)` : text;
    if (source) emit({ type: 'user', text: displayUser, source });
    else this.record({ type: 'user', text: displayUser });
    emit({ type: 'start', model: model.name, num_ctx: numCtx, thinks: caps.includes('thinking') && this.settings.think, has_tools: caps.includes('tools') });
    (async () => {
      try {
        await this.agent.run(promptText, {
          model: model.name, capabilities: caps, workspace, hardware: hw, numCtx, extensions: extra, persona,
          images, host: this.host, universalTools: !!this.settings.universal_tools,
          temperature: this.settings.temperature, think: this.settings.think,
          emit, approve, needsApproval: (name, request, details) => this.needsApproval(name, extra, request, details),
          shell: this.settings.shell, maxSteps: this.settings.max_steps, jobs: this.jobs,
          web: this.settings.web ? this.web : null, signal: controller.signal, undo: this.undo,
        });
      } catch (err) {
        emit({ type: 'error', text: err.message });
      } finally {
        this.chat = null;
        for (const decide of [...this.approvals.values()]) decide(false);
        emit({ type: 'end' });
      }
    })();
  }

  approve(id, allow, { trustDesktop = false } = {}) {
    const decide = this.approvals.get(id);
    if (!decide) throw new EngineError('Cette demande n\u2019est plus active.');
    const item = this.log.find((entry) => entry.kind === 'tool' && entry.id === id);
    if (item && allow === true) item.status = 'running';
    if (allow === true && trustDesktop && item && desktop.SENSITIVE.includes(item.name)) {
      this.agent.seen.desktopBudget = 10;
    }
    // L'autre fenêtre retire ses boutons avant que le résultat n'arrive.
    this.emit('chat', { type: 'decision', id, allow: allow === true });
    decide(allow === true);
  }

  stop() {
    if (this.chat) this.chat.controller.abort();
  }

  resetConversation(source) {
    if (this.chat) throw new EngineError('Arrête d\u2019abord la réponse en cours.');
    this.saveCurrentChat();
    this.previousChatId = this.chatId;
    this.previousMessages = this.agent.messages;
    this.previousUndo = new Map(this.undo);
    this.previousSeen = this.agent.seen;
    this.agent.reset();
    this.undo.clear();
    this.previousLog = this.log;
    this.chatId = chats.newId();
    this.log = [];
    this.logAnswer = null;
    if (source) this.emit('chat', { type: 'reset', source });
  }

  restoreConversation(source) {
    if (this.chat) throw new EngineError('Arrête d\u2019abord la réponse en cours.');
    if (!this.previousMessages) throw new EngineError('Rien à restaurer.');
    this.chatId = this.previousChatId || chats.newId();
    this.agent.messages = this.previousMessages;
    this.agent.seen = this.previousSeen;
    for (const [id, snapshot] of this.previousUndo) this.undo.set(id, snapshot);
    this.previousMessages = null;
    this.log = this.previousLog || [];
    this.previousLog = null;
    if (source) this.emit('chat', { type: 'restore', source });
  }

  /** Annule une écriture ou une modification de fichier faite par l'agent. */
  undoTool(id) {
    const snapshot = this.undo.get(id);
    if (!snapshot) throw new EngineError('Cette modification ne peut plus être annulée.');
    restore(snapshot);
    this.undo.delete(id);
    const item = this.log.find((entry) => entry.kind === 'tool' && entry.id === id);
    if (item) item.undone = true;
    this.emit('chat', { type: 'undone', id });
  }

  // ---------------------------------------------------------------- dossier de travail
  workspace() {
    try {
      return new tools.Workspace(this.settings.workspace);
    } catch (err) {
      throw new EngineError(`Dossier de travail inutilisable : ${err.message}`);
    }
  }

  workspaceInfo() {
    const ws = this.workspace();
    let count = 0;
    let truncated = false;
    const skip = new Set(['.git', 'node_modules']);
    const walk = (dir) => {
      let entries = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch { return; }
      for (const entry of entries) {
        if (truncated) return;
        if (entry.isDirectory()) {
          if (!skip.has(entry.name)) walk(path.join(dir, entry.name));
        } else {
          count += 1;
          if (count >= 5000) truncated = true;
        }
      }
    };
    walk(ws.root);
    return { path: ws.root, count, truncated };
  }

  /** Vide le dossier de travail : le contenu est mis de côté pour pouvoir être restauré. */
  wipeWorkspace() {
    if (this.chat) throw new EngineError('Arrête d\u2019abord la réponse en cours.');
    const ws = this.workspace();
    const entries = fs.readdirSync(ws.root);
    if (!entries.length) return { count: 0, token: '' };
    // Les anciennes sauvegardes sont conservées : un second vidage ne détruit jamais le premier.
    const trash = path.join(config.dataDir(), 'corbeille');
    fs.mkdirSync(trash, { recursive: true, mode: 0o700 });
    const base = stamp();
    let token = base;
    for (let i = 2; fs.existsSync(path.join(trash, token)); i++) token = `${base}-${i}`;
    const folder = path.join(trash, token);
    fs.mkdirSync(folder, { mode: 0o700 });
    fs.writeFileSync(folder + '.origine', ws.root);
    const moved = [];
    try {
      for (const name of entries) {
        moveEntry(path.join(ws.root, name), path.join(folder, name));
        moved.push(name);
      }
    } catch (err) {
      // Vidage impossible à mi-chemin : tout est remis en place.
      for (const name of moved) moveEntry(path.join(folder, name), path.join(ws.root, name));
      throw new EngineError(`Vidage annulé : ${err.message}`);
    }
    this.undo.clear();
    for (const item of this.log) if (item.kind === 'tool') item.undoable = false;
    return { count: entries.length, token };
  }

  restoreWorkspace(token) {
    if (!/^[0-9T-]{10,30}$/.test(String(token))) throw new EngineError('Rien à restaurer.');
    const folder = path.join(config.dataDir(), 'corbeille', token);
    if (!fs.existsSync(folder)) throw new EngineError('Rien à restaurer.');
    // On restaure dans le dossier d'origine, même si le dossier de travail a changé depuis.
    let ws;
    try {
      ws = new tools.Workspace(fs.readFileSync(folder + '.origine', 'utf8'));
    } catch {
      ws = this.workspace();
    }
    for (const name of fs.readdirSync(folder)) {
      const { name: stem, ext } = path.parse(name);
      let target = path.join(ws.root, name);
      for (let i = 1; fs.existsSync(target); i++) target = path.join(ws.root, `${stem} (restauré ${i})${ext}`);
      moveEntry(path.join(folder, name), target);
    }
    fs.rmSync(folder, { recursive: true, force: true });
    fs.rmSync(folder + '.origine', { force: true });
  }

  /** Contenu texte du dossier de travail, pour l'export. */
  exportWorkspace() {
    const ws = this.workspace();
    const files = [];
    const skip = new Set(['.git', 'node_modules']);
    let skipped = 0;
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!skip.has(entry.name)) walk(full);
        } else if (entry.isFile()) {
          try {
            const data = fs.readFileSync(full);
            if (data.length > 1_000_000 || data.subarray(0, 4096).includes(0) || files.length >= 300) skipped += 1;
            else files.push({ path: path.relative(ws.root, full).split(path.sep).join('/'), content: data.toString('utf8') });
          } catch { skipped += 1; }
        }
      }
    };
    walk(ws.root);
    return { dossier: ws.root, exporte_le: new Date().toISOString(), fichiers: files, ignores: skipped };
  }

  // ---------------------------------------------------------------- données
  /** Efface les réglages, les notes de modèles et le benchmark. Les modèles et le dossier de travail restent. */
  resetAll() {
    if (this.busy()) throw new EngineError('Attends la fin de la tâche en cours.');
    this.resetSnapshot = { settings: this.settings, hardware: this.hardware, bench: this.bench, results: this.results };
    this.jobs.stopAll();
    this.settings = { ...config.DEFAULTS };
    this.useEngine();
    this.hardware = null;
    this.bench = null;
    this.results = {};
    for (const name of ['settings.json', 'benchmark.json', 'results.json']) config.remove(name);
    this.agent.reset();
    this.undo.clear();
    this.log = [];
    this.logAnswer = null;
    this.emit('chat', { type: 'reset', source: 'main' }); // Bunny efface aussi ce qu'il affiche
    return { token: 'reset' };
  }

  undoReset() {
    const snapshot = this.resetSnapshot;
    if (!snapshot) throw new EngineError('Rien à restaurer.');
    this.resetSnapshot = null;
    this.settings = snapshot.settings;
    this.useEngine();
    this.hardware = snapshot.hardware;
    this.bench = snapshot.bench;
    this.results = snapshot.results;
    config.save('settings.json', this.settings);
    config.save('results.json', this.results);
    if (this.hardware) config.save('benchmark.json', { hardware: this.hardware, bench: this.bench });
  }

  // ---------------------------------------------------------------- moteur
  async startEngine() {
    this.engine.start();
    for (let i = 0; i < 40; i++) {
      if (await this.engine.version()) return;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    throw new EngineError('Le moteur ne répond pas encore. Réessaie dans quelques secondes.');
  }

  async stopEngine() {
    if (!this.engine.owned) throw new EngineError('Ce moteur n\u2019a pas été lancé par ELY : arrête-le depuis son propre programme.');
    if (this.chat || this.evalJob.running) throw new EngineError('Attends la fin de la tâche en cours.');
    await this.engine.stop();
  }

  async restartEngine() {
    await this.stopEngine();
    await this.startEngine();
  }

  installEngine() {
    return this.engine.install({ openExternal: (url) => this.host.openExternal && this.host.openExternal(url) });
  }

  /** Vérifie ce que le serveur compatible OpenAI sait faire (flux, outils, images, réflexion). */
  startEngineTest() {
    if (this.engine.kind !== 'openai') throw new EngineError('Le test de connexion concerne les serveurs compatibles OpenAI.');
    if (this.busy()) throw new EngineError('Attends la fin de la tâche en cours.');
    const controller = new AbortController();
    this.engineTestController = controller;
    const job = { running: true, done: false, steps: [], error: '' };
    this.engineTest = job;
    const engine = this.engine;
    (async () => {
      try {
        await engine.probe({ report: (steps) => { job.steps = steps.map((step) => ({ ...step })); }, signal: controller.signal });
        this.capabilityCache.clear();
      } catch (err) {
        job.error = controller.signal.aborted ? 'Test annulé.' : err.message;
      } finally {
        job.running = false;
        job.done = true;
        this.engineTestController = null;
      }
    })();
  }

  cancelEngineTest() {
    if (this.engineTestController) this.engineTestController.abort();
  }

  // ---------------------------------------------------------------- Bunny sur le bureau
  companionView() {
    return { ...companion.publicView(this.companion), animations: this.settings.animations, sounds: this.settings.sounds };
  }

  updateCompanion(changes) {
    const previous = this.companion;
    this.companion = companion.update(previous, changes && typeof changes === 'object' ? changes : {});
    this.saveCompanion(previous);
    return this.companionView();
  }

  saveCompanion(previous) {
    companion.save(this.companion);
    this.emit('companion', this.companionView());
    if (this.host.companionChanged) this.host.companionChanged(this.companion, previous);
  }

  /** Choix d'un programme ou d'un modèle de voix, uniquement par la boîte de dialogue du système. */
  async pickCompanionFile(key) {
    if (!companion.PATH_KEYS.includes(key)) throw new EngineError('Choix non prévu.');
    if (!this.host.chooseFile) throw new EngineError('Choix de fichier indisponible.');
    const chosen = await this.host.chooseFile(key, this.companion[key]);
    if (chosen) {
      const previous = this.companion;
      const patch = { [key]: chosen };
      if (key === 'piper_voice') patch.piper_preset = 'custom';
      this.companion = { ...previous, ...patch };
      this.saveCompanion(previous);
    }
    return this.companionView();
  }

  async voiceJob(work) {
    const controller = new AbortController();
    this.voiceJobs.add(controller);
    try {
      return await work(controller.signal);
    } finally {
      this.voiceJobs.delete(controller);
    }
  }

  stopSpeaking() {
    for (const controller of this.voiceJobs) controller.abort();
  }

  // ---------------------------------------------------------------- modèles locaux (.gguf / .basalt) & modules d'amélioration
  moduleJobsSnapshot() {
    const out = {};
    for (const [id, j] of this.moduleJobs) out[id] = { status: j.status, done: j.done, error: j.error };
    return out;
  }

  async pickLocalModel() {
    if (!this.host.chooseLocalModel) throw new EngineError('Choix de fichier indisponible.');
    const chosen = await this.host.chooseLocalModel();
    if (!chosen) return { cancelled: true };
    return { cancelled: false, info: localModels.inspectModelFile(chosen) };
  }

  inspectLocalModelPath(filePath) {
    return { info: localModels.inspectModelFile(filePath) };
  }

  scanLocalModels() {
    return { found: localModels.scanMachine() };
  }

  importLocalModel({ path: filePath, name, importToOllama = true } = {}) {
    const info = localModels.inspectModelFile(filePath);
    if (info.is_adapter) throw new EngineError('Ce fichier GGUF est un adaptateur LoRA : ajoute-le depuis l\u2019onglet Modules → Adaptateurs LoRA.');
    const wantOllama = info.format === 'gguf' && importToOllama !== false;
    if (!wantOllama) {
      const entry = localModels.addEntry({ filePath: info.path, name: name || info.name });
      return { immediate: true, entry };
    }
    if (this.engine.kind !== 'ollama') throw new EngineError('Passe le moteur sur Ollama pour importer un .gguf dans Ollama.');
    if (this.localImportJob.running) throw new EngineError('Un import de modèle est déjà en cours.');
    const tag = localModels.sanitizeTag(name || info.suggested_tag);
    checkName(tag);
    const controller = new AbortController();
    this.localImportController = controller;
    this.localImportJob = { running: true, done: false, name: tag, step: 'Préparation du fichier…', error: '' };
    (async () => {
      try {
        await this.engine.createFromModelfile(tag, [`FROM "${info.path}"`], {
          signal: controller.signal,
          onProgress: (line) => { this.localImportJob.step = line; },
        });
        localModels.addEntry({ filePath: info.path, name: name || info.name, ollamaTag: tag });
        this.capabilityCache.delete(tag);
        if (!this.settings.model) this.updateSettings({ model: tag });
        this.localImportJob.step = 'Import terminé.';
      } catch (err) {
        this.localImportJob.error = controller.signal.aborted ? 'Import annulé.' : err.message;
      } finally {
        this.localImportJob.running = false;
        this.localImportJob.done = true;
        this.localImportController = null;
      }
    })();
    return { immediate: false, tag };
  }

  cancelLocalImport() {
    if (this.localImportController) this.localImportController.abort();
  }

  removeLocalModel(id) {
    return { local_models: localModels.removeEntry(id) };
  }

  useBasaltModel(id) {
    const entry = localModels.load().find((m) => m.id === id);
    if (!entry) throw new EngineError('Modèle local introuvable.');
    const url = this.settings.engine_url || 'http://127.0.0.1:8080';
    this.updateSettings({ engine: 'openai', engine_url: url, engine_model: entry.name });
    return { settings: this.publicSettings(), entry };
  }

  async resolveTargetModel(modelName) {
    const wanted = modelName || this.settings.model;
    const local = localModels.load().find((m) => m.name === wanted || m.ollama_tag === wanted || m.id === wanted);
    let installed = null;
    try {
      if (await this.engine.version()) {
        const list = await this.engine.installedModels();
        installed = list.find((m) => m.name === wanted) || (!local && list[0]) || null;
      }
    } catch { /* moteur arrêté */ }
    if (installed) {
      let caps = [];
      try { caps = await this.capabilities(installed.name, installed.digest); } catch { /* ignoré */ }
      return {
        name: installed.name,
        size_gb: installed.size_gb || (local ? local.size_gb : 0),
        format: local ? local.format : (this.engine.kind === 'openai' ? 'openai' : 'ollama'),
        family: local ? local.family : localModels.inferFamily(installed.name),
        tools: caps.includes('tools'),
        thinking: caps.includes('thinking'),
        vision: caps.includes('vision'),
      };
    }
    if (local) {
      return {
        name: local.name,
        size_gb: local.size_gb,
        format: local.format,
        family: local.family,
        tools: true,
        vision: false,
      };
    }
    return wanted ? { name: wanted, family: localModels.inferFamily(wanted), format: 'ollama', tools: true, vision: false } : null;
  }

  async modulesView(modelName, refresh = false) {
    const targetModel = await this.resolveTargetModel(modelName);
    const hw = this.hardware || this.detected;
    return modules.viewAsync({ targetModel, hardware: hw, jobs: this.moduleJobsSnapshot(), force: !!refresh });
  }

  moduleInstall(id) {
    const mod = modules.loadCatalog().find((m) => m.id === id && m.kind === 'capability');
    if (!mod) throw new EngineError('Module introuvable.');
    if (mod.runtime === 'node') {
      modules.setEnabled(id, true);
      return { immediate: true };
    }
    const current = this.moduleJobs.get(id);
    if (current && !current.done) return { immediate: false };
    const controller = new AbortController();
    const job = { status: 'Préparation…', done: false, error: '', controller };
    this.moduleJobs.set(id, job);
    (async () => {
      try {
        await pythonEnv.installPackages(mod.pip_packages, {
          signal: controller.signal,
          onProgress: (line) => { job.status = line; },
        });
        if (mod.tool_name) modules.setEnabled(id, true);
        job.status = 'Installé';
      } catch (err) {
        job.error = controller.signal.aborted ? 'Installation annulée.' : err.message;
      } finally {
        job.done = true;
      }
    })();
    return { immediate: false };
  }

  moduleCancel(id) {
    const job = this.moduleJobs.get(id);
    if (job && !job.done) job.controller.abort();
  }

  moduleToggle(id, enabled) {
    modules.setEnabled(id, !!enabled);
    return { ok: true };
  }

  async moduleUninstall(id) {
    const mod = modules.loadCatalog().find((m) => m.id === id && m.kind === 'capability');
    if (!mod) throw new EngineError('Module introuvable.');
    modules.setEnabled(id, false);
    if (mod.runtime === 'python' && mod.pip_packages && mod.pip_packages.length) {
      await pythonEnv.uninstallPackages(mod.pip_packages);
    }
    return { ok: true };
  }

  async pickLocalLora({ folder = false, name = '' } = {}) {
    if (!this.host.chooseLora) throw new EngineError('Sélection indisponible.');
    const chosen = await this.host.chooseLora({ folder: !!folder });
    if (!chosen) return { cancelled: true };
    const entry = modules.addLocalLora(chosen, name);
    return { cancelled: false, entry };
  }

  removeLocalLora(id) {
    modules.removeLocalLora(id);
    return { ok: true };
  }

  applyLoraToOllama({ loraId, baseModel, newTag } = {}) {
    if (this.engine.kind !== 'ollama') throw new EngineError('Passe le moteur sur Ollama pour appliquer un LoRA.');
    const lora = modules.loadState().custom_loras.find((l) => l.id === loraId);
    if (!lora) throw new EngineError('Adaptateur LoRA introuvable.');
    if (lora.format !== 'gguf') throw new EngineError('Ollama applique uniquement les adaptateurs LoRA au format .gguf.');
    if (!baseModel) throw new EngineError('Choisis d\u2019abord le modèle de base.');
    const tag = localModels.sanitizeTag(newTag || `${baseModel.replace(/:/g, '-')}-${lora.name}`);
    checkName(tag);
    if (this.localImportJob.running) throw new EngineError('Un import ou assemblage est déjà en cours.');
    const controller = new AbortController();
    this.localImportController = controller;
    this.localImportJob = { running: true, done: false, name: tag, step: 'Application de l\u2019adaptateur LoRA…', error: '' };
    (async () => {
      try {
        await this.engine.createFromModelfile(tag, [`FROM ${baseModel}`, `ADAPTER "${lora.path}"`], {
          signal: controller.signal,
          onProgress: (line) => { this.localImportJob.step = line; },
        });
        this.capabilityCache.delete(tag);
        this.localImportJob.step = 'Variante LoRA créée.';
      } catch (err) {
        this.localImportJob.error = controller.signal.aborted ? 'Annulé.' : err.message;
      } finally {
        this.localImportJob.running = false;
        this.localImportJob.done = true;
        this.localImportController = null;
      }
    })();
    return { tag };
  }

  // ---------------------------------------------------------------- agenda & tâches planifiées
  startScheduler() {
    if (this.schedulerTimer) return;
    setTimeout(() => this.runSchedulerTick(true), 2500).unref();
    this.schedulerTimer = setInterval(() => this.runSchedulerTick(false), 20000);
    this.schedulerTimer.unref();
  }

  async runSchedulerTick(isStartup = false, now = new Date()) {
    const due = scheduler.collectDue(now, { isStartup });
    for (const task of due) {
      await this.executeScheduledTask(task);
    }
    return due;
  }

  async executeScheduledTask(task) {
    if (task.action === 'media') {
      try {
        const prep = desktop.prepare('play_media', { platform: 'spotify', query: task.payload, kind: 'playlist' });
        await desktop.execute('play_media', prep, { host: this.host });
        this.emit('schedule', { task, status: 'ok' });
      } catch (err) {
        this.emit('schedule', { task, status: 'error', error: err.message });
      }
      return;
    }
    if (task.action === 'agent') {
      if (!this.chat && this.settings.model) {
        try {
          await this.sendMessage(`[Tâche planifiée : ${task.title}] ${task.payload}`, 'main');
        } catch { /* modèle ou moteur absent */ }
      }
      this.emit('schedule', { task, status: 'ok' });
      return;
    }
    // reminder
    this.record({ type: 'notice', text: `Rappel (${task.title}) : ${task.payload}` });
    this.emit('chat', { type: 'notice', text: `Rappel (${task.title}) : ${task.payload}` });
    this.emit('schedule', { task, status: 'ok' });
  }

  /** Arrêt propre à la fermeture de la fenêtre. */
  async shutdown() {
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    this.stopSpeaking();
    this.stop();
    this.jobs.stopAll();
    this.cancelEvaluation();
    this.cancelEngineTest();
    this.cancelLocalImport();
    worker.stop();
    native.stop();
    for (const tag of this.pulls.keys()) this.cancelPull(tag);
    for (const id of this.moduleJobs.keys()) this.moduleCancel(id);
    await this.ollama.stop();
    await this.engine.stop();
  }

  // ---------------------------------------------------------------- appels de l'interface
  /** Les seules actions accessibles depuis la fenêtre. */
  api() {
    const host = this.host;
    const need = (fn, label) => {
      if (!fn) throw new EngineError(`${label} indisponible.`);
      return fn;
    };
    return {
      state: () => this.state(),
      tick: () => this.tick(),
      benchmark: () => this.startBenchmark(),
      engineStart: () => this.startEngine(),
      engineStop: () => this.stopEngine(),
      engineRestart: () => this.restartEngine(),
      engineInstall: async () => ({ message: this.installEngine() }),
      pull: ({ tag }) => this.startPull(tag),
      cancelPull: ({ tag }) => this.cancelPull(tag),
      deleteModel: ({ tag }) => this.deleteModel(tag),
      localModelPick: () => this.pickLocalModel(),
      localModelInspect: ({ path: filePath }) => this.inspectLocalModelPath(filePath),
      localModelScan: () => this.scanLocalModels(),
      localModelImport: (args) => this.importLocalModel(args),
      localModelCancel: () => this.cancelLocalImport(),
      localModelRemove: ({ id }) => this.removeLocalModel(id),
      localModelUseBasalt: ({ id }) => this.useBasaltModel(id),
      modulesView: ({ model, refresh }) => this.modulesView(model, refresh),
      moduleInstall: ({ id }) => this.moduleInstall(id),
      moduleCancel: ({ id }) => this.moduleCancel(id),
      moduleToggle: ({ id, enabled }) => this.moduleToggle(id, enabled),
      moduleUninstall: ({ id }) => this.moduleUninstall(id),
      loraPick: ({ folder, name }) => this.pickLocalLora({ folder, name }),
      loraRemove: ({ id }) => this.removeLocalLora(id),
      loraApplyOllama: (args) => this.applyLoraToOllama(args),
      evaluate: ({ tag }) => this.startEvaluation(tag),
      cancelEvaluate: () => this.cancelEvaluation(),
      settings: (changes) => ({ settings: this.publicSettings(this.updateSettings(changes)) }),
      engineTest: () => this.startEngineTest(),
      cancelEngineTest: () => this.cancelEngineTest(),
      send: ({ text, captureScreen }) => this.sendMessage(text, 'main', { captureScreen: !!captureScreen }),
      schedules: () => scheduler.load(),
      scheduleCreate: (input) => scheduler.createTask(input),
      scheduleToggle: ({ id, enabled }) => scheduler.toggleTask(id, enabled),
      scheduleDelete: ({ id }) => scheduler.deleteTask(id),
      approve: ({ id, allow, trustDesktop }) => this.approve(id, allow, { trustDesktop: !!trustDesktop }),
      stop: () => this.stop(),
      resetConversation: () => this.resetConversation('main'),
      restoreConversation: () => this.restoreConversation('main'),
      transcript: () => this.transcript(),
      chatsList: () => chats.listChats(),
      chatLoad: ({ id }) => this.loadSavedChat(id),
      chatRename: ({ id, title }) => chats.renameChat(id, title),
      chatDelete: ({ id }) => { chats.deleteChat(id); return { ok: true }; },
      memoryGet: () => ({ text: memory.load() }),
      memorySet: ({ text }) => ({ text: memory.save(text) }),
      companion: () => this.companionView(),
      companionSet: (changes) => this.updateCompanion(changes),
      companionPick: ({ key }) => this.pickCompanionFile(key),
      companionReset: () => { if (host.companionReset) host.companionReset(); },
      speak: ({ text }) => this.voiceJob((signal) => voice.synthesize(text, this.companion, signal)),
      stopSpeaking: () => this.stopSpeaking(),
      undoTool: ({ id }) => this.undoTool(id),
      workspaceInfo: () => this.workspaceInfo(),
      workspaceOpen: async () => {
        const error = await need(host.openPath, 'Ouverture du dossier')(this.workspace().root);
        if (error) throw new EngineError(error);
      },
      workspaceChoose: async () => {
        const chosen = await need(host.chooseFolder, 'Choix du dossier')(this.settings.workspace);
        if (chosen) this.updateSettings({ workspace: chosen });
        return { path: chosen || null };
      },
      extensions: () => extensions.load().summary(),
      extensionsExamples: () => ({ added: extensions.installExamples() }),
      extensionsOpen: async () => {
        const error = await need(host.openPath, 'Ouverture du dossier')(extensions.ensureFolders().root);
        if (error) throw new EngineError(error);
      },
      folderAdd: () => this.addFolder(),
      folderSet: ({ path: folder, write }) => this.setFolder(folder, write),
      folderRemove: ({ path: folder }) => this.removeFolder(folder),
      jobs: () => this.jobs.list(),
      jobStop: ({ id }) => this.jobs.stop(id),
      workspaceWipe: () => this.wipeWorkspace(),
      workspaceRestore: ({ token }) => this.restoreWorkspace(token),
      exportWorkspace: async () => ({ saved: await need(host.saveText, 'Enregistrement')(`ely-atelier-${stamp()}.json`, JSON.stringify(this.exportWorkspace(), null, 2)) }),
      saveText: async ({ name, text }) => ({ saved: await need(host.saveText, 'Enregistrement')(String(name || 'ely.txt'), String(text || '')) }),
      resetAll: () => this.resetAll(),
      undoReset: () => this.undoReset(),
      quit: async () => { if (host.quit) host.quit(); },
    };
  }

  /** Les seules actions accessibles depuis Bunny sur le bureau : discuter, décider, rien d'autre à régler. */
  companionApi() {
    const all = this.api();
    const allowed = ['approve', 'stop', 'undoTool', 'transcript', 'companion', 'speak', 'stopSpeaking'];
    const api = Object.fromEntries(allowed.map((name) => [name, all[name]]));
    return {
      ...api,
      send: ({ text, captureScreen }) => this.sendMessage(text, 'companion', { captureScreen: !!captureScreen }),
      resetConversation: () => this.resetConversation('companion'),
      restoreConversation: () => this.restoreConversation('companion'),
      mute: ({ muted }) => this.updateCompanion({ voice_enabled: !muted }),
      transcribe: ({ audio }) => this.voiceJob(async (signal) => ({ text: await voice.transcribe(audio, this.companion, signal) })),
    };
  }
}

module.exports = { App, EngineError };
