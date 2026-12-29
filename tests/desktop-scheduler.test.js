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
const desktop = require('../src/desktop');
const scheduler = require('../src/scheduler');

describe('Contrôle bureau & Musique', () => {
  test('prépare les actions souris, clavier et capture avec messages clairs', () => {
    assert.match(desktop.prepare('capture_screen', {}).display, /Capture/);
    assert.match(desktop.prepare('mouse_control', { action: 'click', x: 100, y: 200 }).display, /click à \(100, 200\)/);
    assert.throws(() => desktop.prepare('mouse_control', { action: 'click' }), /coordonnées/);
    assert.match(desktop.prepare('keyboard_type', { text: 'Bonjour' }).display, /Bonjour/);
    assert.throws(() => desktop.prepare('keyboard_type', {}), /Indique/);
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
