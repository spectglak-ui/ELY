'use strict';
// node --test "tests/*.test.js"  —  Bunny sur le bureau : réglages, placement, conversation partagée, voix
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { describe, test } = require('node:test');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ely-bunny-'));
process.env.HOME = path.join(TMP, 'maison');
process.env.USERPROFILE = process.env.HOME;
process.env.ELY_DATA_DIR = path.join(process.env.HOME, '.ely');
fs.mkdirSync(process.env.HOME, { recursive: true });

const { App } = require('../src/app');
const companion = require('../src/companion');
const voice = require('../src/voice');
const { speakable, nextSentence } = require('../renderer/speech-text');

const unix = { skip: process.platform === 'win32' };
const wait = async (ok) => { while (!ok()) await new Promise((resolve) => setTimeout(resolve, 5)); };

function scripted(replies) {
  const seen = [];
  return {
    seen,
    kind: 'ollama',
    installedModels: async () => [{ name: 'm', size_gb: 1, digest: '' }],
    capabilities: async () => ['tools'],
    async* chatStream(payload) {
      seen.push(JSON.parse(JSON.stringify(payload)));
      yield { message: replies.shift() || { content: 'fini' }, done: true };
    },
  };
}
const call = (name, args) => ({ content: '', tool_calls: [{ function: { name, arguments: args } }] });

function newApp(replies = []) {
  const engine = scripted(replies);
  const events = [];
  const app = new App({ engine, host: { send: (channel, payload) => events.push([channel, payload]) } });
  app.updateSettings({ model: 'm', workspace: path.join(TMP, 'atelier'), policy: 'ask' });
  return { app, engine, events, chat: () => events.filter(([c]) => c === 'chat').map(([, e]) => e) };
}

/** Un programme factice écrit en JavaScript, à la place de Piper ou de Whisper. */
function fakeProgram(name, code) {
  const file = path.join(TMP, name);
  fs.writeFileSync(file, `#!${process.execPath}\n${code}`, { mode: 0o755 });
  return file;
}
const WAV = () => {
  const data = Buffer.alloc(44 + 320);
  data.write('RIFF', 0);
  data.writeUInt32LE(36 + 320, 4);
  data.write('WAVEfmt ', 8);
  return data;
};

describe('Réglages de Bunny', () => {
  test('les valeurs incorrectes sont refusées', () => {
    const base = { ...companion.DEFAULTS };
    assert.equal(companion.update(base, { fur: '#AABBCC' }).fur, '#aabbcc');
    assert.throws(() => companion.update(base, { fur: 'red;}' }), /Couleur/);
    assert.throws(() => companion.update(base, { accessory: 'épée' }), /Choix/);
    assert.throws(() => companion.update(base, { voice_engine: 'cloud' }), /Choix/);
    assert.equal(companion.update(base, { name: '  Léo\n\u0000  ' }).name, 'Léo');
    assert.equal(companion.update(base, { name: '' }).name, 'Bunny');
    assert.equal(companion.update(base, { volume: 7 }).volume, 1);
    assert.equal(companion.update(base, { inconnu: 1 }).inconnu, undefined);
  });

  test('la page ne peut pas choisir le programme à lancer, seulement l\u2019effacer', () => {
    const base = { ...companion.DEFAULTS, piper_path: '/opt/piper', whisper_path: '/opt/whisper' };
    assert.equal(companion.update(base, { piper_path: '/bin/sh' }).piper_path, '/opt/piper');
    assert.equal(companion.update(base, { whisper_path: '' }).whisper_path, '');
    assert.equal(companion.update(base, { x: 5, y: 5 }).x, null);
  });

  test('le serveur de voix doit être sur la machine ou le réseau local', () => {
    const base = { ...companion.DEFAULTS };
    assert.equal(companion.update(base, { tts_url: '127.0.0.1:4123/v1' }).tts_url, 'http://127.0.0.1:4123');
    assert.throws(() => companion.update(base, { tts_url: 'https://api.openai.com' }), /réseau local/);
  });

  test('un fichier abîmé retombe sur les valeurs par défaut', () => {
    fs.mkdirSync(process.env.ELY_DATA_DIR, { recursive: true });
    fs.writeFileSync(path.join(process.env.ELY_DATA_DIR, 'companion.json'),
      JSON.stringify({ fur: 'url(x)', size: 'xxl', name: 12, enabled: 'oui', x: 40, y: 50 }));
    const loaded = companion.load();
    assert.equal(loaded.fur, companion.DEFAULTS.fur);
    assert.equal(loaded.size, 'm');
    assert.equal(loaded.name, 'Bunny');
    assert.equal(loaded.enabled, false);
    assert.equal(loaded.x, 40);
    fs.rmSync(path.join(process.env.ELY_DATA_DIR, 'companion.json'));
  });
});

describe('Placement à l\u2019écran', () => {
  const screen = { x: 0, y: 0, width: 1920, height: 1040 };
  const inside = (area, box) => box.x >= area.x && box.y >= area.y
    && box.x + box.width <= area.x + area.width && box.y + box.height <= area.y + area.height;
  const check = (area, anchor, size) => {
    const place = companion.layout(companion.clampAnchor(anchor, size, area), size, area);
    assert.ok(inside(area, place.bounds), 'fenêtre hors de l\u2019écran');
    const local = { x: 0, y: 0, width: place.bounds.width, height: place.bounds.height };
    assert.ok(inside(local, { x: place.bunny.x, y: place.bunny.y, width: size, height: size }), 'Bunny hors de la fenêtre');
    assert.ok(inside(local, place.panel), 'chat hors de la fenêtre');
    const overlap = place.panel.y < place.bunny.y + size && place.panel.y + place.panel.height > place.bunny.y;
    assert.ok(!overlap, 'le chat recouvre Bunny');
    return place;
  };

  test('le chat s\u2019ouvre là où il y a de la place', () => {
    const low = check(screen, { x: null, y: null }, 140);
    assert.deepEqual([low.side, low.vert], ['right', 'up']);
    const high = check(screen, { x: 0, y: 0 }, 140);
    assert.deepEqual([high.side, high.vert], ['left', 'down']);
  });

  test('partout, à toutes les tailles, sur un petit écran ou un second écran', () => {
    for (const area of [screen, { x: -1280, y: 24, width: 1280, height: 700 }, { x: 1920, y: 0, width: 1024, height: 600 }]) {
      for (const size of Object.values(companion.SIZES)) {
        for (const fx of [-0.5, 0, 0.3, 0.5, 0.7, 1, 1.5]) {
          for (const fy of [-0.5, 0, 0.3, 0.5, 0.7, 1, 1.5]) check(area, { x: area.x + fx * area.width, y: area.y + fy * area.height }, size);
        }
      }
    }
  });

  test('les zones cliquables', () => {
    const rects = companion.cleanRects([{ x: 10, y: 10, width: 20, height: 20 }, { x: 'a' }, null, { x: 1, y: 1, width: -1, height: 4 }]);
    assert.equal(rects.length, 1);
    assert.ok(companion.hits(rects, { x: 15, y: 15 }));
    assert.ok(!companion.hits(rects, { x: 40, y: 15 }));
    assert.deepEqual(companion.cleanRects('n\u2019importe quoi'), []);
  });
});

describe('Conversation partagée entre ELY et le bureau', () => {
  test('les deux fenêtres reçoivent le message et la décision, et la transcription suit', async () => {
    const { app, chat } = newApp([call('write_file', { path: 'a.txt', content: 'x' }), { content: 'C\u2019est fait.' }]);
    await app.companionApi().send({ text: 'Écris a.txt' });
    await wait(() => chat().some((e) => e.type === 'tool'));
    assert.deepEqual(chat()[0], { type: 'user', text: 'Écris a.txt', source: 'companion' });
    assert.equal(app.transcript().busy, true);
    const pending = app.transcript().items.find((i) => i.kind === 'tool');
    assert.equal(pending.status, 'pending');
    assert.equal(pending.args.content, 'x');

    app.api().approve({ id: pending.id, allow: true });
    await wait(() => chat().some((e) => e.type === 'end'));
    assert.ok(chat().some((e) => e.type === 'decision' && e.allow));
    assert.deepEqual(app.transcript().items.map((i) => i.kind), ['user', 'tool', 'agent']);
    assert.equal(app.transcript().items[1].status, 'ok');

    app.companionApi().undoTool({ id: pending.id });
    assert.equal(app.transcript().items[1].undone, true);
    assert.ok(!fs.existsSync(path.join(TMP, 'atelier', 'a.txt')));

    app.companionApi().resetConversation();
    assert.equal(app.transcript().items.length, 0);
    assert.deepEqual(chat().at(-1), { type: 'reset', source: 'companion' });
    app.api().restoreConversation();
    assert.equal(app.transcript().items.length, 3);
    assert.deepEqual(chat().at(-1), { type: 'restore', source: 'main' });
  });

  test('le nom et la personnalité ne s\u2019appliquent qu\u2019aux demandes du bureau', async () => {
    const { app, engine, chat } = newApp();
    app.updateCompanion({ name: 'Léo', personality: 'Parle comme un pirate.' });
    await app.api().send({ text: 'Bonjour' });
    await wait(() => app.chat === null);
    await app.companionApi().send({ text: 'Bonjour' });
    await wait(() => app.chat === null);
    assert.doesNotMatch(engine.seen[0].messages[0].content, /pirate|Léo/);
    assert.match(engine.seen[1].messages[0].content, /« Léo »[\s\S]*pirate/);
    assert.equal(chat().filter((e) => e.type === 'end').length, 2);
  });

  test('depuis le bureau, un modèle installé est choisi s\u2019il n\u2019y en a pas encore', async () => {
    const { app } = newApp();
    app.updateSettings({ model: '' });
    await app.companionApi().send({ text: 'Bonjour' });
    await wait(() => app.chat === null);
    assert.equal(app.settings.model, 'm');
  });

  test('Bunny sur le bureau n\u2019a accès qu\u2019à la conversation', () => {
    const { app } = newApp();
    const names = Object.keys(app.companionApi()).sort();
    assert.deepEqual(names, ['approve', 'companion', 'mute', 'resetConversation', 'restoreConversation', 'send', 'speak',
      'stop', 'stopSpeaking', 'transcribe', 'transcript', 'undoTool']);
    app.companionApi().mute({ muted: true, enabled: true, name: 'x' });
    assert.equal(app.companion.voice_enabled, false);
    assert.equal(app.companion.name === 'x', false);
  });

  test('un fichier de voix ne se choisit que par la boîte de dialogue', async () => {
    const { app } = newApp();
    app.host.chooseFile = async () => '/opt/piper/piper';
    await assert.rejects(() => app.api().companionPick({ key: 'tts_url' }), /non prévu/);
    const view = await app.api().companionPick({ key: 'piper_path' });
    assert.equal(view.piper_path, '/opt/piper/piper');
    assert.equal(view.files.piper_path, false);
    assert.equal(view.mic_ready, false);
  });
});

describe('Voix', () => {
  test('ce qui est dit à voix haute', () => {
    const text = speakable('## Titre\n**Voici** `npm test` :\n```js\nconst secret = 1;\n```\nVoir [le guide](http://x) ou https://exemple.fr/a. 🎉\n- un\n- deux');
    assert.doesNotMatch(text, /[*`#]|secret|http|🎉/);
    assert.match(text, /Voici npm test/);
    assert.match(text, /Le code est dans le chat/);
    assert.match(text, /Voir le guide ou un lien/);
    assert.equal(speakable('2 * 3 et mon_fichier.txt'), '2 3 et mon_fichier.txt');
  });

  test('les phrases partent au fil de l\u2019eau, sans couper un bloc de code', () => {
    let raw = 'Bonjour à toi. Voici le co';
    const first = nextSentence(raw, 0);
    assert.equal(first.text, 'Bonjour à toi.');
    assert.equal(nextSentence(raw, first.next), null);
    raw = 'Voici le code demandé :\n```\na. b.\n\n';
    const intro = nextSentence(raw, 0);
    assert.equal(intro.text, 'Voici le code demandé :');
    assert.equal(nextSentence(raw, intro.next), null);
    raw += '```\nVoilà pour toi.';
    assert.equal(nextSentence(raw, intro.next).text, 'Le code est dans le chat.');
    assert.equal(nextSentence('Oui.', 0), null);
    assert.equal(nextSentence('Oui.', 0, true).text, 'Oui.');
  });

  test('Piper reçoit le texte sur son entrée et rend le son', unix, async () => {
    const model = path.join(TMP, 'voix.onnx');
    fs.writeFileSync(model, 'x');
    const log = path.join(TMP, 'piper.log');
    const program = fakeProgram('piper', `
const fs = require('node:fs');
const args = process.argv.slice(2);
const text = fs.readFileSync(0, 'utf8');
fs.writeFileSync(${JSON.stringify(log)}, JSON.stringify({ args, text }));
fs.writeFileSync(args[args.indexOf('--output_file') + 1], 'RIFF-son');`);
    const settings = { ...companion.DEFAULTS, voice_engine: 'piper', piper_path: program, piper_voice: model, voice_rate: 1, voice_pitch: 1.5 };
    const audio = await voice.synthesize('Salut ; "$(rm -rf /)"\nça va ?', settings);
    assert.equal(audio.toString(), 'RIFF-son');
    const seen = JSON.parse(fs.readFileSync(log, 'utf8'));
    assert.equal(seen.text, 'Salut ; "$(rm -rf /)" ça va ?\n');
    assert.deepEqual(seen.args.slice(0, 2), ['--model', model]);
    assert.equal(seen.args.at(-1), '1.500');
    assert.ok(!fs.existsSync(seen.args[3]), 'le fichier temporaire doit être effacé');
  });

  test('une voix mal réglée ou qui échoue donne un message clair', unix, async () => {
    const settings = { ...companion.DEFAULTS, voice_engine: 'piper' };
    await assert.rejects(() => voice.synthesize('a', settings), /Choisis d\u2019abord/);
    await assert.rejects(() => voice.synthesize('a', { ...settings, piper_path: '/nulle/part' }), /introuvable/);
    const broken = fakeProgram('casse', 'console.error("voix illisible"); process.exit(1);');
    await assert.rejects(() => voice.synthesize('a', { ...settings, piper_path: broken, piper_voice: broken }), /voix illisible/);
    const slow = fakeProgram('lent', 'setTimeout(() => {}, 20000);');
    const controller = new AbortController();
    const pending = voice.synthesize('a', { ...settings, piper_path: slow, piper_voice: slow }, controller.signal);
    setTimeout(() => controller.abort(), 100);
    await assert.rejects(() => pending, /Annulé/);
  });

  test('serveur de voix local : format OpenAI, sans redirection', async () => {
    const seen = [];
    const server = http.createServer(async (req, res) => {
      const chunks = [];
      for await (const chunk of req) chunks.push(chunk);
      seen.push([req.url, JSON.parse(Buffer.concat(chunks).toString('utf8'))]);
      if (seen.length > 1) {
        res.writeHead(302, { location: 'http://exemple.invalid/' });
        return res.end();
      }
      res.writeHead(200, { 'content-type': 'audio/wav' });
      return res.end('RIFF-serveur');
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    const settings = { ...companion.DEFAULTS, voice_engine: 'server', tts_url: `http://127.0.0.1:${server.address().port}`, tts_voice: 'lapin' };
    try {
      assert.equal((await voice.synthesize('Bonjour', settings)).toString(), 'RIFF-serveur');
      assert.equal(seen[0][0], '/v1/audio/speech');
      assert.deepEqual([seen[0][1].input, seen[0][1].voice, seen[0][1].response_format], ['Bonjour', 'lapin', 'wav']);
      await assert.rejects(() => voice.synthesize('Bonjour', settings), /ne répond pas/);
    } finally {
      server.close();
    }
  });

  test('Whisper transcrit un enregistrement et ignore les annotations de silence', unix, async () => {
    const program = fakeProgram('whisper', 'console.log("  [BLANK_AUDIO] Ouvre le dossier. (musique) ");');
    const settings = { ...companion.DEFAULTS, whisper_path: program, whisper_model: program };
    assert.equal(await voice.transcribe(WAV(), settings), 'Ouvre le dossier.');
    await assert.rejects(() => voice.transcribe(Buffer.from('pas du son'), settings), /non valide/);
  });
});

describe('Bunny sous Linux avec Wayland', () => {
  const base = {
    platform: 'linux', env: { XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' },
    argv: ['/opt/ELY/ely', '--no-sandbox'], execPath: '/opt/ELY/ely', isPackaged: true,
  };

  test('ELY se relance sous XWayland, une seule fois', () => {
    assert.deepEqual(companion.x11Relaunch(base), { file: '/opt/ELY/ely', args: ['--no-sandbox', '--ozone-platform=x11'] });
    assert.equal(companion.x11Relaunch({ ...base, argv: [...base.argv, '--ozone-platform=x11'] }), null);
    assert.equal(companion.x11Relaunch({ ...base, argv: [...base.argv, '--ozone-platform=wayland'] }), null);
    assert.equal(companion.x11Relaunch({ ...base, platform: 'win32' }), null);
    assert.equal(companion.x11Relaunch({ ...base, env: { XDG_SESSION_TYPE: 'x11', DISPLAY: ':0' } }), null);
    assert.equal(companion.x11Relaunch({ ...base, env: { XDG_SESSION_TYPE: 'wayland' } }), null, 'sans XWayland');
  });

  test('une AppImage se relance par son fichier, pas par celui d\u2019un autre programme', () => {
    const env = { ...base.env, APPIMAGE: '/home/moi/ELY.AppImage', APPDIR: '/tmp/.mount_ELY' };
    const inside = companion.x11Relaunch({ ...base, env, execPath: '/tmp/.mount_ELY/ely' });
    assert.equal(inside.file, '/home/moi/ELY.AppImage');
    assert.equal(companion.x11Relaunch({ ...base, env }).file, '/opt/ELY/ely');
  });

  test('la découpe de la fenêtre couvre Bunny et ses bulles sans sortir de la fenêtre', () => {
    const bounds = { width: 380, height: 660 };
    const rects = companion.shape([{ x: 0, y: 100, width: 380, height: 50 }], { x: 230, y: 510, size: 140 }, bounds);
    assert.equal(rects.length, 2);
    for (const r of rects) {
      assert.ok(r.x >= 0 && r.y >= 0 && r.x + r.width <= bounds.width && r.y + r.height <= bounds.height);
    }
    assert.ok(rects[0].x <= 230 && rects[0].y <= 510, 'Bunny entier');
    assert.deepEqual(rects[1], { x: 0, y: 76, width: 380, height: 98 });
  });
});
