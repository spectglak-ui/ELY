'use strict';
// node --test "tests/*.test.js"
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, before, describe, test } = require('node:test');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ely-test-'));
process.env.ELY_DATA_DIR = path.join(TMP, 'data');

const { App } = require('../src/app');
const { Ollama, checkName, EngineError } = require('../src/engine');
const recommend = require('../src/recommend');
const tools = require('../src/tools');
const { parseEtime } = require('../src/monitor');
const { agentScore } = require('../src/evaluate');
const { makeServer } = require('./fake-ollama');

const machine = (ram, { vram = 0, unified = false, disk = 500 } = {}) => ({
  ram_gb: ram, unified, disk_free_gb: disk,
  gpus: vram ? [{ name: 'GPU', vendor: 'nvidia', vram_gb: vram, usable: true }] : [],
});

describe('Recommandation', () => {
  const best = (hw, bandwidth = 15, usage = 'general') => recommend.recommend(hw, { memory_gbps: bandwidth }, usage).picks[0].tag;

  test('les choix grandissent avec la machine', () => {
    assert.equal(best(machine(7.8), 8), 'qwen3.5:4b');
    assert.equal(best(machine(15.6), 18), 'qwen3.5:9b');
    assert.equal(best(machine(64, { vram: 24 })), 'qwen3.8:27b');
    assert.equal(best(machine(64, { unified: true })), 'qwen4:35b-a3b');
  });

  test('ne propose jamais ce qui ne rentre pas', () => {
    for (const hw of [machine(4), machine(8), machine(16, { vram: 8 }), machine(32, { unified: true }), machine(128, { vram: 48 })]) {
      for (const usage of ['general', 'code', 'rapide']) {
        const advice = recommend.recommend(hw, { memory_gbps: 12 }, usage);
        const rows = Object.fromEntries(advice.models.map((m) => [m.tag, m]));
        for (const pick of advice.picks) assert.notEqual(rows[pick.tag].mode, 'trop_grand');
      }
    }
  });

  test('le choix « Plus léger » est bien plus léger', () => {
    for (const ram of [6, 7.8, 15.6, 32]) {
      const advice = recommend.recommend(machine(ram), { memory_gbps: 13 }, 'general');
      const size = Object.fromEntries(advice.models.map((m) => [m.tag, m.size]));
      for (const pick of advice.picks.filter((p) => p.label === 'Plus léger')) {
        for (const other of advice.picks.filter((p) => p !== pick)) assert.ok(size[pick.tag] < size[other.tag]);
      }
    }
  });

  test('un disque plein ne donne aucun choix', () => {
    assert.deepEqual(recommend.recommend(machine(16, { disk: 0.5 }), {}, 'general').picks, []);
  });
});

describe('Sécurité des outils', () => {
  let ws;
  before(() => { ws = new tools.Workspace(fs.mkdtempSync(path.join(TMP, 'ws-'))); });
  const run = (name, args) => tools.execute(name, args, ws, {});

  test('impossible de sortir du dossier de travail', async () => {
    const outside = path.join(TMP, 'secret.txt');
    fs.writeFileSync(outside, 'confidentiel');
    for (const p of ['../secret.txt', outside, 'a/../../secret.txt']) {
      assert.match(await run('read_file', { path: p }), /Accès refusé/);
    }
    assert.match(await run('write_file', { path: '../x', content: '1' }), /Accès refusé/);
    if (process.platform !== 'win32') {
      fs.symlinkSync(outside, path.join(ws.root, 'lien'));
      assert.match(await run('read_file', { path: 'lien' }), /Accès refusé/);
      assert.doesNotMatch(await run('search_files', { query: 'confid' }), /confidentiel/);
      assert.match(await run('write_file', { path: 'lien', content: 'écrasé' }), /Accès refusé/);
      assert.equal(fs.readFileSync(outside, 'utf8'), 'confidentiel');
    }
  });

  test('outils sur les fichiers', async () => {
    await run('write_file', { path: 'd/a.txt', content: 'un deux\ntrois' });
    assert.match(await run('search_files', { query: 'DEUX' }), /a\.txt:1/);
    await run('edit_file', { path: 'd/a.txt', old_text: 'deux', new_text: '2' });
    assert.equal(await run('read_file', { path: 'd/a.txt' }), 'un 2\ntrois');
    assert.match(await run('edit_file', { path: 'd/a.txt', old_text: 'zzz', new_text: '' }), /une seule fois/);
    assert.match(await run('format_disk', {}), /outil inconnu/);
    assert.match(await run('read_file', {}), /Paramètre manquant/);
  });

  test('délai et annulation des commandes', { skip: process.platform === 'win32' }, async () => {
    const start = Date.now();
    assert.match(await tools.runCommand(ws, { command: 'sleep 20' }, { timeout: 1000 }), /arrêtée après/);
    assert.match(await tools.runCommand(ws, { command: 'sleep 20' }, { cancelled: () => true }), /commande arrêtée/);
    assert.ok(Date.now() - start < 8000);
  });

  test('noms de modèles refusés (cloud, caractères étranges)', () => {
    for (const name of ['gemma4:cloud', 'gpt-oss:120b-cloud', 'a b', '../x', '', null]) {
      assert.throws(() => checkName(name), EngineError);
    }
    assert.equal(checkName('qwen3.5:4b'), 'qwen3.5:4b');
  });
});

describe('Application', () => {
  let fake;
  let app;
  let events;
  let autoAnswer;

  const wait = async (condition, label = 'condition') => {
    for (let i = 0; i < 400; i++) {
      if (condition()) return;
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    assert.fail(`délai dépassé : ${label}`);
  };

  before(async () => {
    fake = makeServer();
    const url = await fake.listen();
    events = [];
    app = new App({
      engine: new Ollama(url),
      host: {
        send(channel, payload) {
          if (channel !== 'chat') return;
          events.push(payload);
          if (payload.type === 'tool' && payload.needs_approval && autoAnswer !== undefined) app.approve(payload.id, autoAnswer);
        },
      },
    });
    app.updateSettings({ workspace: path.join(TMP, 'atelier') });
  });

  after(async () => { await fake.close(); });

  /** Envoie un message et renvoie les événements reçus jusqu'à la fin. */
  async function chat(text, allow) {
    events.length = 0;
    autoAnswer = allow;
    await app.sendMessage(text);
    await wait(() => events.some((e) => e.type === 'end'), 'fin de la réponse');
    return [...events];
  }

  async function install() {
    app.startPull('qwen3.5:4b');
    await wait(() => app.pulls.get('qwen3.5:4b').done, 'installation');
    app.updateSettings({ model: 'qwen3.5:4b' });
    app.resetConversation();
  }

  test('installation, test du modèle, modèles cloud cachés', async () => {
    await install();
    const state = await app.state();
    assert.deepEqual(state.installed.map((m) => m.name), ['qwen3.5:4b']);
    assert.equal(state.engine.running, true);
    await app.startEvaluation('qwen3.5:4b');
    await wait(() => !app.evalJob.running, 'test du modèle');
    assert.equal(app.evalJob.error, '');
    const result = app.results['qwen3.5:4b'];
    assert.deepEqual([result.tool_passed, result.logic_passed], [5, 2]);
    assert.equal(result.tokens_per_second, 20);
    assert.equal(result.score, 60 + 15 + 20);
  });

  test('une erreur de téléchargement est signalée', async () => {
    app.startPull('inconnu:1b');
    await wait(() => app.pulls.get('inconnu:1b').done);
    assert.match(app.pulls.get('inconnu:1b').error, /does not exist/);
    assert.throws(() => app.startPull('gemma4:cloud'), EngineError);
  });

  test('une écriture demande l\u2019accord, et le refus la bloque', async () => {
    await install();
    const target = path.join(app.settings.workspace, 'liste.txt');
    const refused = await chat('Crée liste.txt', false);
    assert.equal(fs.existsSync(target), false);
    assert.match(refused.find((e) => e.type === 'tool_result').result, /Refusé/);
    await chat('Crée liste.txt', true);
    assert.match(fs.readFileSync(target, 'utf8'), /Potager/);
  });

  test('la lecture est directe, l\u2019historique est renvoyé, le contexte est annoncé', async () => {
    await install();
    const got = await chat('Quels fichiers ?');
    assert.deepEqual(got.filter((e) => e.type === 'tool').map((e) => e.needs_approval), [false]);
    const done = got.find((e) => e.type === 'done');
    assert.equal(done.context_used, 420);
    assert.equal(got[0].type, 'start');
    assert.equal(got[got.length - 1].type, 'end');
    const sent = fake.requests.filter(([url]) => url === '/api/chat').pop()[1];
    assert.deepEqual(sent.messages.map((m) => m.role), ['system', 'user', 'assistant', 'tool']);
    assert.equal(sent.messages[3].tool_name, 'list_files');
  });

  test('« Arrêter » refuse la demande en attente', { skip: process.platform === 'win32' }, async () => {
    await install();
    events.length = 0;
    autoAnswer = undefined;
    await app.sendMessage('Lance une commande');
    await wait(() => events.some((e) => e.type === 'tool'), 'demande d\u2019accord');
    app.stop();
    await wait(() => events.some((e) => e.type === 'end'), 'fin');
    assert.match(events.find((e) => e.type === 'tool_result').result, /Refusé|Annulé/);
    assert.equal(app.chat, null);
    assert.equal(app.approvals.size, 0);
  });

  test('politique « auto » : écriture directe, commande avec accord ; « all » : tout direct', async () => {
    await install();
    app.updateSettings({ policy: 'auto' });
    let got = await chat('Crée salut.txt');
    assert.equal(got.find((e) => e.type === 'tool').needs_approval, false);
    assert.equal(fs.readFileSync(path.join(app.settings.workspace, 'salut.txt'), 'utf8'), 'bonjour');
    app.resetConversation();
    got = await chat('Lance une commande', false);
    assert.equal(got.find((e) => e.type === 'tool').needs_approval, true);
    app.resetConversation();
    app.updateSettings({ policy: 'all' });
    got = await chat('Lance une commande');
    assert.equal(got.find((e) => e.type === 'tool').needs_approval, false);
    assert.match(got.find((e) => e.type === 'tool_result').result, /bonjour depuis ELY/);
    app.updateSettings({ policy: 'ask' });
  });

  test('hors du dossier, la lecture demande l\u2019accord même en « Tout autoriser »', async () => {
    await install();
    fs.writeFileSync(path.join(TMP, 'secret.txt'), 'confidentiel');
    app.updateSettings({ policy: 'all' });
    const got = await chat('Lis le secret', false);
    app.updateSettings({ policy: 'ask' });
    assert.equal(got.find((e) => e.type === 'tool').needs_approval, true);
    assert.match(got.find((e) => e.type === 'tool_result').result, /Refusé/);
  });

  test('une modification de fichier peut être annulée', async () => {
    await install();
    const target = path.join(app.settings.workspace, 'liste.txt');
    fs.writeFileSync(target, 'avant');
    const got = await chat('Crée liste.txt', true);
    const result = got.find((e) => e.type === 'tool_result');
    assert.equal(result.undoable, true);
    assert.match(fs.readFileSync(target, 'utf8'), /Potager/);
    app.undoTool(result.id);
    assert.equal(fs.readFileSync(target, 'utf8'), 'avant');
    assert.throws(() => app.undoTool(result.id), EngineError);
    // Fichier créé par l'agent : l'annulation le supprime.
    fs.rmSync(path.join(app.settings.workspace, 'salut.txt'), { force: true });
    const created = await chat('Crée salut.txt', true);
    assert.equal(fs.existsSync(path.join(app.settings.workspace, 'salut.txt')), true);
    app.undoTool(created.find((e) => e.type === 'tool_result').id);
    assert.equal(fs.existsSync(path.join(app.settings.workspace, 'salut.txt')), false);
  });

  test('vider le dossier de travail, puis le restaurer', () => {
    const root = app.workspace().root;
    fs.rmSync(root, { recursive: true, force: true });
    fs.mkdirSync(path.join(root, 'sous'), { recursive: true });
    fs.writeFileSync(path.join(root, 'a.txt'), 'A');
    fs.writeFileSync(path.join(root, 'sous', 'b.txt'), 'B');
    assert.equal(app.workspaceInfo().count, 2);
    const { count, token } = app.wipeWorkspace();
    assert.equal(count, 2);
    assert.deepEqual(fs.readdirSync(root), []);
    fs.writeFileSync(path.join(root, 'a.txt'), 'nouveau');
    app.restoreWorkspace(token);
    assert.equal(fs.readFileSync(path.join(root, 'a.txt'), 'utf8'), 'nouveau');
    assert.equal(fs.readFileSync(path.join(root, 'a (restauré 1).txt'), 'utf8'), 'A');
    assert.equal(fs.readFileSync(path.join(root, 'sous', 'b.txt'), 'utf8'), 'B');
    assert.throws(() => app.restoreWorkspace('../../etc'), EngineError);
  });

  test('exporter le dossier de travail ignore les fichiers binaires', () => {
    const root = app.workspace().root;
    fs.writeFileSync(path.join(root, 'image.bin'), Buffer.from([0, 1, 2, 3]));
    const exported = app.exportWorkspace();
    assert.ok(exported.fichiers.some((f) => f.path === 'a.txt'));
    assert.ok(!exported.fichiers.some((f) => f.path === 'image.bin'));
    assert.equal(exported.ignores, 1);
  });

  test('réglages : valeurs vérifiées, sauvegardées, et réinitialisation annulable', () => {
    assert.throws(() => app.updateSettings({ num_ctx: 123 }), EngineError);
    assert.throws(() => app.updateSettings({ temperature: 9 }), EngineError);
    assert.throws(() => app.updateSettings({ workspace: '   ' }), EngineError);
    assert.throws(() => app.updateSettings({ model: 'x:cloud' }), EngineError);
    app.updateSettings({ temperature: 0.3, accent: 'violet', density: 'compact', policy: 'auto', sounds: false });
    app.updateSettings({ accent: 'rouge-pétant', policy: 'tout' });   // valeurs inconnues ignorées
    assert.equal(app.settings.accent, 'violet');
    assert.equal(app.settings.policy, 'auto');
    const saved = JSON.parse(fs.readFileSync(path.join(process.env.ELY_DATA_DIR, 'settings.json'), 'utf8'));
    assert.equal(saved.temperature, 0.3);
    app.resetAll();
    assert.equal(app.settings.accent, 'lime');
    assert.equal(app.settings.policy, 'ask');
    assert.equal(fs.existsSync(path.join(process.env.ELY_DATA_DIR, 'settings.json')), false);
    app.undoReset();
    assert.equal(app.settings.accent, 'violet');
    assert.equal(app.settings.temperature, 0.3);
    app.updateSettings({ accent: 'lime', density: 'comfort', policy: 'ask', sounds: true });
  });

  test('un seul message à la fois, et un modèle absent est signalé', async () => {
    await install();
    events.length = 0;
    autoAnswer = undefined;
    await app.sendMessage('Lance une commande');
    await assert.rejects(() => app.sendMessage('Autre'), /déjà en cours/);
    app.stop();
    await wait(() => app.chat === null);
    app.updateSettings({ model: '' });
    await assert.rejects(() => app.sendMessage('Bonjour'), /pas installé/);
  });

  test('l\u2019interface ne peut appeler que les actions prévues', () => {
    const names = Object.keys(app.api());
    for (const forbidden of ['exec', 'eval', 'readFile', 'writeFile', 'openExternal', 'shell']) assert.ok(!names.includes(forbidden));
    assert.ok(names.includes('send') && names.includes('approve') && names.includes('stop'));
  });
});

describe('Petits utilitaires', () => {
  test('durées de processus (ps etime)', () => {
    assert.equal(parseEtime('00:05'), 5);
    assert.equal(parseEtime('01:02:03'), 3723);
    assert.equal(parseEtime('2-00:00:10'), 172810);
    assert.equal(parseEtime('n/a'), null);
  });

  test('note d\u2019un modèle sur 100', () => {
    assert.equal(agentScore(5, 5, 2, 2, 25), 100);
    assert.equal(agentScore(0, 5, 0, 2, 0), 0);
    assert.equal(agentScore(5, 5, 2, 2, 50), 100);
  });
});
