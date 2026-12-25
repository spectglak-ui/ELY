'use strict';
// node --test "tests/*.test.js"  —  connecteur « serveur compatible OpenAI »
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { after, describe, test } = require('node:test');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ely-openai-'));
process.env.ELY_DATA_DIR = path.join(TMP, 'data');

const { App } = require('../src/app');
const { Ollama, EngineError } = require('../src/engine');
const { OpenAICompat, normalizeUrl, isLocalHost, toOpenAIMessages, ThinkSplitter, solidPng } = require('../src/engine-openai');
const http = require('node:http');
const { makeServer } = require('./fake-openai');

const wait = async (condition, label = 'condition') => {
  for (let i = 0; i < 600; i++) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(`délai dépassé : ${label}`);
};

describe('Adresse du serveur', () => {
  test('complète et nettoie l\u2019adresse', () => {
    assert.equal(normalizeUrl('127.0.0.1:8080'), 'http://127.0.0.1:8080');
    assert.equal(normalizeUrl(' http://localhost:8080/ '), 'http://localhost:8080');
    assert.equal(normalizeUrl('http://localhost:1234/v1/'), 'http://localhost:1234');
    assert.equal(normalizeUrl('http://[::1]:8080'), 'http://[::1]:8080');
  });

  test('refuse ce qui n\u2019est ni sur la machine ni sur le réseau local', () => {
    for (const bad of ['', 'https://api.openai.com', 'http://8.8.8.8:80', 'http://exemple.fr', 'http://127.0.0.1.evil.com', 'ftp://127.0.0.1',
      'http://user:pass@127.0.0.1', 'http://172.32.0.1', 'http://300.1.1.1']) {
      assert.throws(() => normalizeUrl(bad), EngineError, bad);
    }
    for (const good of ['127.0.0.1', '192.168.1.20', '10.0.0.5', '172.16.0.1', 'localhost', 'monpc.local', 'fd12::1', 'fe80::1']) {
      assert.ok(isLocalHost(good), good);
    }
  });
});

describe('Redirections', () => {
  test('un serveur ne peut pas renvoyer ELY vers une autre adresse', async () => {
    const hits = [];
    const server = http.createServer((req, res) => { hits.push(req.url); res.writeHead(302, { Location: 'http://192.0.2.1/vole' }); res.end(); });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const engine = new OpenAICompat({ url: `http://127.0.0.1:${server.address().port}`, key: 'secret' });
      assert.equal(await engine.version(), null);
      await assert.rejects(() => engine.installedModels());
      await assert.rejects(() => engine.chat({ model: 'x', messages: [{ role: 'user', content: 'a' }] }));
      assert.ok(hits.length >= 3);
    } finally {
      server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
  });
});

describe('Traduction des messages', () => {
  test('appels d\u2019outils : identifiants appariés, arguments en texte', () => {
    const out = toOpenAIMessages([
      { role: 'user', content: 'Lis a.txt' },
      { role: 'assistant', content: '', thinking: 'je réfléchis', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'a.txt' } } }, { function: { name: 'list_files', arguments: {} } }] },
      { role: 'tool', tool_name: 'read_file', content: 'contenu' },
      { role: 'tool', tool_name: 'list_files', content: 'a.txt' },
    ]);
    assert.equal(out[1].tool_calls.length, 2);
    assert.equal(out[1].tool_calls[0].function.arguments, '{"path":"a.txt"}');
    assert.equal(out[1].thinking, undefined);
    assert.equal(out[2].tool_call_id, out[1].tool_calls[0].id);
    assert.equal(out[3].tool_call_id, out[1].tool_calls[1].id);
    assert.notEqual(out[2].tool_call_id, out[3].tool_call_id);
  });

  test('un identifiant donné par le serveur est conservé ; les images deviennent des data URL', () => {
    const out = toOpenAIMessages([
      { role: 'assistant', content: '', tool_calls: [{ id: 'abc', function: { name: 'x', arguments: '{}' } }] },
      { role: 'tool', content: 'ok' },
      { role: 'user', content: 'Regarde', images: [solidPng(8, [1, 2, 3]), 'data:image/jpeg;base64,AAAA'] },
    ]);
    assert.equal(out[1].tool_call_id, 'abc');
    assert.equal(out[2].content[0].text, 'Regarde');
    assert.match(out[2].content[1].image_url.url, /^data:image\/png;base64,iVBOR/);
    assert.equal(out[2].content[2].image_url.url, 'data:image/jpeg;base64,AAAA');
  });

  test('l\u2019image de test est un vrai PNG', () => {
    const data = Buffer.from(solidPng(16, [255, 0, 0]), 'base64');
    assert.deepEqual([...data.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    assert.equal(data.readUInt32BE(16), 16);
    assert.equal(data.subarray(-8, -4).toString('latin1'), 'IEND');
  });
});

describe('Séparation de la réflexion', () => {
  const run = (pieces) => {
    const splitter = new ThinkSplitter();
    const out = { content: '', thinking: '' };
    for (const piece of [...pieces.map((p) => splitter.push(p)), splitter.flush()]) for (const [kind, text] of piece) out[kind] += text;
    return out;
  };

  test('balises coupées entre deux morceaux', () => {
    assert.deepEqual(run(['<thi', 'nk>Je pe', 'nse</th', 'ink>\n\nBonjour']), { content: 'Bonjour', thinking: 'Je pense' });
  });

  test('texte sans balise, et signe « < » ordinaire', () => {
    assert.deepEqual(run(['a < b ', 'et c <d']), { content: 'a < b et c <d', thinking: '' });
  });

  test('réflexion jamais refermée', () => {
    assert.deepEqual(run(['<think>sans fin']), { content: '', thinking: 'sans fin' });
  });
});

describe('Avec un serveur compatible OpenAI', () => {
  const servers = [];
  const apps = [];
  after(async () => { for (const s of servers) await s.close(); });

  async function start(options = {}, settings = {}) {
    const fake = makeServer(options);
    servers.push(fake);
    const url = await fake.listen();
    const events = [];
    const state = { answer: undefined };
    const app = new App({
      engine: new Ollama('http://127.0.0.1:9'),
      host: {
        send(channel, payload) {
          if (channel !== 'chat') return;
          events.push(payload);
          if (payload.type === 'tool' && payload.needs_approval && state.answer !== undefined) app.approve(payload.id, state.answer);
        },
      },
    });
    apps.push(app);
    app.updateSettings({ workspace: path.join(TMP, `atelier-${apps.length}`), engine: 'openai', engine_url: url, ...settings });
    const chat = async (text, allow) => {
      events.length = 0;
      state.answer = allow;
      await app.sendMessage(text);
      await wait(() => events.some((e) => e.type === 'end'), 'fin de la réponse');
      return [...events];
    };
    const probe = async () => {
      app.startEngineTest();
      await wait(() => app.engineTest.done, 'test de connexion');
      return app.engineTest;
    };
    return { fake, url, app, events, chat, probe };
  }
  const select = (app) => app.updateSettings({ model: 'qwen4-fake' });

  test('l\u2019état décrit un serveur externe et ne montre jamais la clé', async () => {
    const { app } = await start({ key: 'secret-123' }, { engine_key: 'secret-123' });
    const state = await app.state();
    assert.equal(state.engine.kind, 'openai');
    assert.equal(state.engine.managed, false);
    assert.equal(state.engine.running, true);
    assert.deepEqual(state.installed.map((m) => m.name), ['qwen4-fake']);
    assert.equal(state.settings.engine_key, '');
    assert.equal(state.settings.engine_key_set, true);
    const returned = app.api().settings({ temperature: 0.5 });
    assert.ok(!JSON.stringify(returned).includes('secret-123'));
    assert.ok(!JSON.stringify(state).includes('secret-123'));
  });

  test('une clé refusée est signalée clairement', async () => {
    const { app } = await start({ key: 'bonne' }, { engine_key: 'mauvaise' });
    const state = await app.state();
    assert.equal(state.engine.running, true);
    assert.match(state.engine.error, /clé API/);
    app.updateSettings({ engine_key: 'bonne' });
    assert.equal((await app.state()).engine.error, undefined);
  });

  test('outils : lecture directe, écriture avec accord, identifiants renvoyés au serveur', async () => {
    const { app, chat, fake } = await start();
    select(app);
    const got = await chat('Quels fichiers ?');
    assert.deepEqual(got.filter((e) => e.type === 'tool').map((e) => [e.name, e.needs_approval]), [['list_files', false]]);
    assert.equal(got[0].type, 'start');
    assert.equal(got[0].has_tools, true);
    const done = got.find((e) => e.type === 'done');
    assert.equal(done.tokens, 120);
    assert.equal(done.context_used, 420);
    assert.ok(done.tokens_per_second > 0);
    const sent = fake.requests[fake.requests.length - 1];
    assert.deepEqual(sent.messages.map((m) => m.role), ['system', 'user', 'assistant', 'tool']);
    assert.equal(sent.messages[3].tool_call_id, sent.messages[2].tool_calls[0].id);
    assert.equal(typeof sent.messages[2].tool_calls[0].function.arguments, 'string');
    assert.equal(sent.stream_options.include_usage, true);

    const refused = await chat('Crée salut.txt', false);
    assert.match(refused.find((e) => e.type === 'tool_result').result, /Refusé/);
    assert.equal(fs.existsSync(path.join(app.settings.workspace, 'salut.txt')), false);
    await chat('Crée salut.txt', true);
    assert.equal(fs.readFileSync(path.join(app.settings.workspace, 'salut.txt'), 'utf8'), 'bonjour');
  });

  test('le test d\u2019un modèle donne une note', async () => {
    const { app } = await start();
    select(app);
    await app.startEvaluation('qwen4-fake');
    await wait(() => !app.evalJob.running, 'test du modèle');
    assert.equal(app.evalJob.error, '');
    const result = app.results['qwen4-fake'];
    assert.deepEqual([result.tool_passed, result.logic_passed], [5, 2]);
    assert.ok(result.tokens_per_second > 0);
  });

  test('test de connexion : tout fonctionne', async () => {
    const { app, probe, fake } = await start();
    const test = await probe();
    assert.equal(test.error, '');
    assert.deepEqual(test.steps.map((s) => [s.id, s.status]), [['reach', 'ok'], ['models', 'ok'], ['stream', 'ok'], ['tools', 'ok'], ['vision', 'ok'], ['effort', 'ok']]);
    const caps = await app.engine.capabilities();
    assert.deepEqual(caps.sort(), ['completion', 'thinking', 'tools', 'vision']);
    assert.equal(app.engine.profile.effort, 'off');
    const image = fake.requests.find((r) => r.messages.some((m) => Array.isArray(m.content)));
    assert.equal(image.messages[0].content[0].type, 'image_url');
    // Le résultat est mémorisé pour la prochaine ouverture d'ELY.
    const again = app.makeEngine();
    assert.equal(again.profile.vision, true);
  });

  test('test de connexion : serveur limité', async () => {
    const { app, probe } = await start({ tools: false, vision: false, streamOptions: false, streaming: false, efforts: [], models: false }, { engine_model: 'mon-modele' });
    const test = await probe();
    assert.deepEqual(test.steps.map((s) => [s.id, s.status]), [['reach', 'ok'], ['models', 'warn'], ['stream', 'warn'], ['tools', 'fail'], ['vision', 'fail'], ['effort', 'warn']]);
    assert.deepEqual((await app.engine.capabilities()).sort(), ['completion']);
    // Bunny peut quand même discuter : pas de flux, pas de stream_options, pas d'outils.
    app.updateSettings({ model: 'mon-modele' });
    const events = [];
    app.host.send = (channel, payload) => channel === 'chat' && events.push(payload);
    await app.sendMessage('Bonjour');
    await wait(() => events.some((e) => e.type === 'end'));
    assert.equal(events.some((e) => e.type === 'error'), false);
    assert.match(events.filter((e) => e.type === 'token').map((e) => e.text).join(''), /Bunny/);
    assert.equal(events[0].has_tools, false);
  });

  test('serveur injoignable', async () => {
    const { app, probe, fake } = await start();
    await fake.close();
    const test = await probe();
    assert.deepEqual(test.steps.map((s) => [s.id, s.status]), [['reach', 'fail']]);
    assert.equal((await app.state()).engine.running, false);
  });

  test('la réflexion est affichée à part, avec ou sans balises', async () => {
    const tagged = await start({ thinkTags: true });
    select(tagged.app);
    const a = await tagged.chat('Bonjour');
    assert.match(a.filter((e) => e.type === 'thinking').map((e) => e.text).join(''), /Je réfléchis/);
    assert.equal(a.filter((e) => e.type === 'token').map((e) => e.text).join('').includes('<think>'), false);

    const effort = await start();
    await effort.probe();
    select(effort.app);
    effort.app.updateSettings({ think: true });
    const b = await effort.chat('Bonjour');
    assert.equal(effort.fake.requests[effort.fake.requests.length - 1].reasoning_effort, 'high');
    assert.match(b.filter((e) => e.type === 'thinking').map((e) => e.text).join(''), /Je regarde/);
    effort.app.updateSettings({ think: false });
    await effort.chat('Bonjour');
    assert.equal(effort.fake.requests[effort.fake.requests.length - 1].reasoning_effort, 'off');
  });

  test('Arrêter coupe une réponse en cours', async () => {
    const { app, fake } = await start({ delay: 40 });
    select(app);
    const events = [];
    app.host.send = (channel, payload) => channel === 'chat' && events.push(payload);
    await app.sendMessage('Bonjour');
    await wait(() => events.some((e) => e.type === 'token'));
    app.stop();
    await wait(() => app.chat === null);
    assert.ok(events.some((e) => e.type === 'stopped'));
    assert.ok(fake.requests.length >= 1);
  });

  test('ELY ne gère pas les modèles ni le démarrage d\u2019un serveur externe', async () => {
    const { app } = await start();
    assert.throws(() => app.startPull('qwen3.5:4b'), /propre programme/);
    await assert.rejects(() => app.deleteModel('qwen4-fake'), /propre programme/);
    await assert.rejects(() => app.startEngine(), /démarre-le toi-même/);
    assert.throws(() => app.installEngine(), /propre programme/);
  });

  test('réglages du moteur : adresse locale obligatoire, changement de moteur, retour à Ollama', async () => {
    const { app, url } = await start();
    assert.throws(() => app.updateSettings({ engine_url: 'https://api.openai.com' }), /réseau local/);
    assert.throws(() => app.updateSettings({ engine: 'nuage' }), EngineError);
    assert.throws(() => app.updateSettings({ engine_url: '' }), /Indique/);
    select(app);
    assert.equal(app.settings.model, 'qwen4-fake');
    app.updateSettings({ engine: 'ollama' });
    assert.equal(app.settings.model, '', 'le modèle d\u2019un autre moteur est oublié');
    assert.equal(app.engine.kind, 'ollama');
    assert.equal(app.agent.engine, app.engine);
    app.updateSettings({ engine: 'openai', engine_url: `${url}/v1` });
    assert.equal(app.settings.engine_url, url);
    assert.equal(app.engine.kind, 'openai');
    assert.equal(app.api().engineTest !== undefined, true);
  });

  test('un test ne peut pas être lancé avec Ollama', async () => {
    const { app } = await start();
    app.updateSettings({ engine: 'ollama' });
    assert.throws(() => app.startEngineTest(), EngineError);
  });
});
