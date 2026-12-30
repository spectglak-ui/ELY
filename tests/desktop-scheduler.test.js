'use strict';
// Tests de l'agenda/planificateur, du contrôle bureau (capture, souris, clavier, Spotify) et des accords associés.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, test } = require('node:test');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ely-desk-'));
process.env.HOME = path.join(TMP, 'home');
process.env.USERPROFILE = process.env.HOME;
process.env.ELY_DATA_DIR = path.join(process.env.HOME, '.ely');
fs.mkdirSync(process.env.HOME, { recursive: true });

const { App } = require('../src/app');
const { trim } = require('../src/agent');
const desktop = require('../src/desktop');
const { native } = require('../src/native');
const scheduler = require('../src/scheduler');

describe('Pont natif Rust (ely-native)', () => {
  test('répond en quelques millisecondes à ping, desktop_state et memory si compilé', async () => {
    if (!native.available()) return;
    const t0 = Date.now();
    const pong = await native.call('ping');
    assert.equal(pong.text, 'pong');
    const st = await desktop.getLiveState();
    assert.match(st.cursor, /^-?\d+,-?\d+$/);
    assert.match(st.screen, /^\d+x\d+$/);
    const mem = await native.call('memory');
    assert.ok(mem.total_gb > 0);
    const elapsed = Date.now() - t0;
    assert.ok(elapsed < 3000, `Trop lent : ${elapsed} ms`);
    native.stop();
  });
});

describe('Contrôle bureau & Musique', () => {
  test('prépare les actions souris, clavier, capture et séquence groupée', () => {
    assert.match(desktop.prepare('desktop_state', {}).display, /fenêtre active/);
    assert.match(desktop.prepare('capture_screen', {}).display, /Capture/);
    assert.match(desktop.prepare('mouse_control', { action: 'click', x: 100, y: 200 }).display, /click à \(100, 200\)/);
    assert.throws(() => desktop.prepare('mouse_control', { action: 'click' }), /coordonnées/);
    assert.match(desktop.prepare('keyboard_type', { text: 'Bonjour' }).display, /Bonjour/);
    assert.throws(() => desktop.prepare('keyboard_type', {}), /Indique/);

    const seq = desktop.prepare('desktop_sequence', {
      steps: [
        { action: 'click', x: 120, y: 240 },
        { action: 'wait', ms: 200 },
        { action: 'type', text: 'Lo-Fi' },
        { action: 'key', key: 'enter' },
      ],
      observe_after: true,
    });
    assert.equal(seq.steps.length, 4);
    assert.equal(seq.observeAfter, true);
    assert.match(seq.display, /Séquence bureau \(4 étapes \+ capture\)/);
  });

  test('confiance bureau (×10) évite de redemander sur les actions suivantes, et trim garde les 2 dernières images', async () => {
    const msgs = [
      { role: 'user', content: '1', images: ['img1'] },
      { role: 'user', content: '2', images: ['img2'] },
      { role: 'user', content: '3', images: ['img3'] },
    ];
    trim(msgs, 50000);
    assert.equal(msgs[0].images, undefined);
    assert.deepEqual(msgs[1].images, ['img2']);
    assert.deepEqual(msgs[2].images, ['img3']);

    let step = 0;
    const engine = {
      kind: 'ollama',
      installedModels: async () => [{ name: 'v', size_gb: 2, digest: '' }],
      capabilities: async () => ['tools', 'vision'],
      async* chatStream() {
        step += 1;
        if (step === 1) yield { message: { content: '', tool_calls: [{ function: { name: 'capture_screen', arguments: {} } }] }, done: true };
        else if (step === 2) yield { message: { content: '', tool_calls: [{ function: { name: 'capture_screen', arguments: {} } }] }, done: true };
        else yield { message: { content: 'Fini.' }, done: true };
      },
    };
    const asked = [];
    const app = new App({
      engine,
      host: {
        send: (ch, ev) => {
          if (ch === 'chat' && ev.type === 'tool') {
            asked.push(ev.needs_approval);
            if (ev.needs_approval) app.approve(ev.id, true, { trustDesktop: true });
          }
        },
        captureScreen: async (target) => {
          fs.writeFileSync(target, 'PNG');
          return { path: target, base64: 'ZmFrZS1wbmc=', width: 1280, height: 720 };
        },
      },
    });
    app.updateSettings({ model: 'v', workspace: path.join(TMP, 'atelier'), policy: 'ask' });
    await app.sendMessage('Regarde deux fois', 'main');
    while (app.chat) await new Promise((r) => setTimeout(r, 10));
    assert.deepEqual(asked, [true, false]);
  });

  test('construit les liens Spotify / YouTube Music / Deezer pour une playlist', () => {
    assert.equal(
      desktop.buildMediaUri({ platform: 'spotify', query: 'Ma Playlist Chill', kind: 'playlist' }),
      'spotify:search:Ma%20Playlist%20Chill:playlists',
    );
    assert.equal(
      desktop.buildMediaUri({ platform: 'spotify', query: 'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M', kind: 'playlist' }),
      'spotify:playlist:37i9dQZF1DXcBWIGoYBM5M',
    );
    assert.equal(
      desktop.buildMediaUri({ platform: 'youtube_music', query: 'Daft Punk', kind: 'search' }),
      'https://music.youtube.com/search?q=Daft%20Punk',
    );
  });

  test('capture_screen joint l\u2019image au modèle si Vision est activé et demande l\u2019accord', async () => {
    const seen = [];
    const engine = {
      kind: 'ollama',
      installedModels: async () => [{ name: 'v', size_gb: 2, digest: '' }],
      capabilities: async () => ['tools', 'vision'],
      async* chatStream(payload) {
        seen.push(JSON.parse(JSON.stringify(payload)));
        if (seen.length === 1) {
          yield { message: { content: '', tool_calls: [{ function: { name: 'capture_screen', arguments: {} } }] }, done: true };
        } else {
          yield { message: { content: 'Je vois ton écran.' }, done: true };
        }
      },
    };
    const events = [];
    const app = new App({
      engine,
      host: {
        send: (ch, ev) => {
          events.push([ch, ev]);
          if (ch === 'chat' && ev.type === 'tool' && ev.needs_approval) app.approve(ev.id, true);
        },
        captureScreen: async (target) => {
          fs.writeFileSync(target, 'PNG');
          return { path: target, base64: 'ZmFrZS1wbmc=', width: 1920, height: 1080 };
        },
      },
    });
    app.updateSettings({ model: 'v', workspace: path.join(TMP, 'atelier'), policy: 'ask' });
    await app.sendMessage('Regarde mon écran', 'main');
    while (app.chat) await new Promise((r) => setTimeout(r, 10));

    const toolEv = events.find(([, e]) => e.type === 'tool' && e.name === 'capture_screen');
    assert.ok(toolEv && toolEv[1].needs_approval === true);
    assert.equal(seen[1].messages.at(-1).role, 'user');
    assert.deepEqual(seen[1].messages.at(-1).images, ['ZmFrZS1wbmc=']);
  });
});

describe('Agenda & Planificateur', () => {
  test('crée, liste, déclenche au démarrage et à l\u2019heure prévue, puis supprime', async () => {
    const startup = scheduler.createTask({ title: 'Bonjour', cadence: 'startup', action: 'reminder', payload: 'Bienvenue !' });
    const daily = scheduler.createTask({ title: 'Musique', cadence: 'daily', time: '08:30', action: 'media', payload: 'Lo-Fi Beats' });
    const once = scheduler.createTask({ title: 'Réunion', cadence: 'once', date: '2026-12-30', time: '14:15', action: 'reminder', payload: 'Appel client' });
    assert.equal(scheduler.load().length, 3);

    const dueStart = scheduler.collectDue(new Date('2026-12-30T08:00:00'), { isStartup: true });
    assert.deepEqual(dueStart.map((t) => t.id), [startup.id]);

    const dueDaily = scheduler.collectDue(new Date('2026-12-30T08:30:00'));
    assert.deepEqual(dueDaily.map((t) => t.id), [daily.id]);
    // Ne se redéclenche pas deux fois dans la même minute :
    assert.equal(scheduler.collectDue(new Date('2026-12-30T08:30:40')).length, 0);

    const dueOnce = scheduler.collectDue(new Date('2026-12-30T14:15:00'));
    assert.deepEqual(dueOnce.map((t) => t.id), [once.id]);
    assert.equal(scheduler.load().find((t) => t.id === once.id).enabled, false);

    scheduler.deleteTask(startup.id);
    scheduler.deleteTask(daily.id);
    scheduler.deleteTask(once.id);
    assert.equal(scheduler.load().length, 0);
  });
});
