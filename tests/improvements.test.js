'use strict';
// Tests : mémoire persistante, historique multi-chats, mode outils universels (ReAct) et modèle dédié au compagnon.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, test } = require('node:test');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ely-imp-'));
process.env.HOME = path.join(TMP, 'home');
process.env.USERPROFILE = process.env.HOME;
process.env.ELY_DATA_DIR = path.join(process.env.HOME, '.ely');
fs.mkdirSync(process.env.HOME, { recursive: true });

const { App } = require('../src/app');
const { parseReactCalls, systemPrompt } = require('../src/agent');
const chats = require('../src/chats');
const memory = require('../src/memory');
const modules = require('../src/modules');

describe('Mémoire persistante (memory.md)', () => {
  test('enregistre, ajoute des faits sans doublon et injecte dans le prompt système', () => {
    memory.save('');
    assert.equal(memory.load(), '');
    memory.appendFact('Éditeur préféré : VS Code');
    memory.appendFact('Éditeur préféré : VS Code');
    memory.appendFact('Playlist favorite : Lo-Fi Chill');
    const txt = memory.load();
    assert.equal(txt.split('\n').length, 2);
    const sys = systemPrompt(TMP, true, [], '', [], {}, { memory: txt });
    assert.match(sys, /VS Code/);
    assert.match(sys, /Lo-Fi Chill/);
  });
});

describe('Historique multi-conversations', () => {
  test('sauvegarde, liste, renomme, recharge et supprime une conversation', async () => {
    const engine = {
      kind: 'ollama',
      installedModels: async () => [{ name: 'm-main', size_gb: 2, digest: '' }],
      capabilities: async () => ['tools'],
      async* chatStream() {
        yield { message: { content: 'Réponse enregistrée.' }, done: true };
      },
    };
    const app = new App({ engine, host: { send: () => {} } });
    app.updateSettings({ model: 'm-main', workspace: path.join(TMP, 'atelier') });
    await app.sendMessage('Premier message test', 'main');
    while (app.chat) await new Promise((r) => setTimeout(r, 10));

    const firstId = app.chatId;
    const list = chats.listChats();
    assert.ok(list.some((c) => c.id === firstId && /Premier message/.test(c.title)));

    chats.renameChat(firstId, 'Mon Projet Audio');
    assert.equal(chats.loadChat(firstId).title, 'Mon Projet Audio');

    app.resetConversation('main');
    assert.notEqual(app.chatId, firstId);
    assert.equal(app.transcript().items.length, 0);

    app.loadSavedChat(firstId);
    assert.equal(app.chatId, firstId);
    assert.equal(app.transcript().items.length, 2);

    chats.deleteChat(firstId);
    assert.equal(chats.loadChat(firstId), null);
  });
});

describe('Outils universels (ReAct) & Modèle dédié compagnon', () => {
  test('parseReactCalls extrait les appels JSON entre balises <tool_call>', () => {
    const parsed = parseReactCalls('Je vais vérifier :\n<tool_call>{"name":"list_files","arguments":{"path":"."}}</tool_call>');
    assert.equal(parsed.length, 1);
    assert.equal(parsed[0].function.name, 'list_files');
    assert.deepEqual(parsed[0].function.arguments, { path: '.' });
  });

  test('un modèle sans tools natifs peut exécuter un outil via ReAct', async () => {
    const atelier = path.join(TMP, 'atelier-react');
    fs.mkdirSync(atelier, { recursive: true });
    fs.writeFileSync(path.join(atelier, 'hello.txt'), 'salut', 'utf8');

    const seen = [];
    const engine = {
      kind: 'ollama',
      installedModels: async () => [{ name: 'small-no-tools', size_gb: 1, digest: '' }],
      capabilities: async () => ['completion'], // pas de 'tools'
      async* chatStream(payload) {
        seen.push(JSON.parse(JSON.stringify(payload)));
        if (seen.length === 1) {
          yield { message: { content: '<tool_call>{"name":"list_files","arguments":{"path":"."}}</tool_call>' }, done: true };
        } else {
          yield { message: { content: 'J\u2019ai vu hello.txt.' }, done: true };
        }
      },
    };
    const events = [];
    const app = new App({ engine, host: { send: (ch, ev) => ch === 'chat' && events.push(ev) } });
    app.updateSettings({ model: 'small-no-tools', workspace: atelier, universal_tools: true });
    await app.sendMessage('Liste les fichiers', 'main');
    while (app.chat) await new Promise((r) => setTimeout(r, 10));

    assert.equal(seen.length, 2);
    assert.equal(seen[0].tools, undefined);
    assert.match(seen[1].messages.at(-1).content, /hello\.txt/);
    assert.ok(events.some((e) => e.type === 'tool_result' && /hello\.txt/.test(e.result)));
  });

  test('le compagnon bureau utilise companion_model quand il est défini', async () => {
    const usedModels = [];
    const engine = {
      kind: 'ollama',
      installedModels: async () => [
        { name: 'heavy-model', size_gb: 18, digest: '' },
        { name: 'fast-model', size_gb: 2, digest: '' },
      ],
      capabilities: async () => ['tools'],
      async* chatStream(payload) {
        usedModels.push(payload.model);
        yield { message: { content: 'OK' }, done: true };
      },
    };
    const app = new App({ engine, host: { send: () => {} } });
    app.updateSettings({ model: 'heavy-model', companion_model: 'fast-model', workspace: path.join(TMP, 'atelier-cmp') });

    await app.sendMessage('Salut atelier', 'main');
    while (app.chat) await new Promise((r) => setTimeout(r, 10));
    await app.sendMessage('Salut bureau', 'companion');
    while (app.chat) await new Promise((r) => setTimeout(r, 10));

    assert.deepEqual(usedModels, ['heavy-model', 'fast-model']);
  });

  test('hasWorkerTask identifie les tâches routées vers le worker persistant', () => {
    assert.equal(modules.hasWorkerTask('memoire_rag'), true);
    assert.equal(modules.hasWorkerTask('lire_image_ocr'), true);
    assert.equal(modules.hasWorkerTask('generer_image'), true);
    assert.equal(modules.hasWorkerTask('inconnu'), false);
  });
});
