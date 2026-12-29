'use strict';
// Les commandes lancées en arrière-plan : elles continuent pendant que Bunny fait autre chose.
const tools = require('./tools');

const MAX_RUNNING = 5;
const KEPT = 20;
const MAX_UNREAD = 12000;
const FIRST_LOOK = 1500;

class Jobs {
  /** `onChange` est appelé quand une commande démarre ou se termine. */
  constructor({ onChange = () => {} } = {}) {
    this.jobs = new Map();
    this.nextId = 1;
    this.onChange = onChange;
  }

  list() {
    return [...this.jobs.values()].map(({ id, command, running, code, started }) => ({ id, command, running, code, started }));
  }

  async start(ws, command, shell) {
    if (this.list().filter((job) => job.running).length >= MAX_RUNNING) {
      return { ok: false, text: `Erreur : déjà ${MAX_RUNNING} commandes en arrière-plan. Arrêtes-en une avec stop_command.` };
    }
    const child = tools.spawnShell(ws, command, shell);
    const job = { id: this.nextId++, command, child, running: true, stopped: false, code: null, unread: '', started: Date.now() };
    let ended;
    const end = new Promise((resolve) => { ended = resolve; });
    const finish = (code) => {
      if (!job.running) return;
      job.running = false;
      job.code = code === null || code === undefined ? 'interrompu' : code;
      ended();
      this.onChange();
    };
    const collect = (chunk) => { job.unread = (job.unread + chunk).slice(-MAX_UNREAD); };
    for (const stream of [child.stdout, child.stderr]) {
      stream.setEncoding('utf8');
      stream.on('data', collect);
    }
    child.on('error', (err) => {
      collect(`(${err.message})`);
      finish(null);
    });
    child.on('close', finish);
    this.jobs.set(job.id, job);
    this.forget();
    this.onChange();
    // Une commande mal écrite échoue tout de suite : on le dit dès le lancement.
    let timer;
    await Promise.race([end, new Promise((resolve) => { timer = setTimeout(resolve, FIRST_LOOK); })]);
    clearTimeout(timer);
    return this.check(job.id);
  }

  /** Les plus vieilles commandes terminées sont oubliées. */
  forget() {
    for (const [id, job] of this.jobs) {
      if (this.jobs.size <= KEPT) return;
      if (!job.running) this.jobs.delete(id);
    }
  }

  find(id) {
    return this.jobs.get(Number(id));
  }

  /** État et sortie pas encore lue. */
  check(id) {
    const job = this.find(id);
    if (!job) return { ok: false, text: `Erreur : aucune commande en arrière-plan n° ${id}.` };
    let state = `en cours depuis ${Math.round((Date.now() - job.started) / 1000)} s`;
    if (!job.running) state = job.stopped ? 'arrêtée' : `terminée, code de sortie : ${job.code}`;
    const output = job.unread.replace(/^\ufeff/, '') || '(pas de nouvelle sortie)';
    job.unread = '';
    return { ok: job.running || job.stopped || job.code === 0, text: `Commande en arrière-plan n° ${job.id} : ${state}\n${output}` };
  }

  stop(id) {
    const job = this.find(id);
    if (!job) return { ok: false, text: `Erreur : aucune commande en arrière-plan n° ${id}.` };
    if (job.running) {
      job.stopped = true;
      tools.killTree(job.child);
    }
    return { ok: true, text: `Commande n° ${job.id} arrêtée.` };
  }

  /** À la fermeture d'ELY : rien ne doit rester tourner dans son dos. */
  stopAll() {
    for (const job of this.jobs.values()) {
      if (job.running) {
        job.stopped = true;
        tools.killTree(job.child, { sync: true });
      }
    }
  }
}

module.exports = { Jobs, MAX_RUNNING };
