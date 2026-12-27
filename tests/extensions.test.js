'use strict';
// node --test "tests/*.test.js"  —  compétences, outils personnalisés et corrections associées
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, test } = require('node:test');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ely-ext-'));
process.env.HOME = path.join(TMP, 'maison');
process.env.USERPROFILE = process.env.HOME;
process.env.ELY_DATA_DIR = path.join(process.env.HOME, '.ely');
fs.mkdirSync(path.join(process.env.HOME, 'Documents'), { recursive: true });

const { App } = require('../src/app');
const { trim } = require('../src/agent');
const extensions = require('../src/extensions');
const tools = require('../src/tools');

const unix = { skip: process.platform === 'win32' };
const workspace = () => new tools.Workspace(fs.mkdtempSync(path.join(TMP, 'ws-')));

/** Un moteur factice : chaque appel au modèle consomme la réponse suivante. */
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

async function converse(app, text, allow) {
  const events = [];
  app.host.send = (channel, event) => {
    if (channel !== 'chat') return;
    events.push(event);
    if (event.type === 'tool' && event.needs_approval) app.approve(event.id, allow);
  };
  await app.sendMessage(text);
  while (!events.some((e) => e.type === 'end')) await new Promise((resolve) => setTimeout(resolve, 10));
  return events;
}

function newApp(replies, settings = {}) {
  const engine = scripted(replies);
  const app = new App({ engine });
  app.updateSettings({ model: 'm', workspace: path.join(TMP, 'atelier'), policy: 'ask', ...settings });
  return { app, engine };
}

const writeTool = (name, spec) => fs.writeFileSync(path.join(extensions.ensureFolders().tools, `${name}.json`),
  JSON.stringify({ nom: name, description: 'test', ...spec }));

describe('Compétences et outils personnalisés', () => {
  test('les exemples se chargent et ne remplacent rien', () => {
    assert.equal(extensions.installExamples(), 4);
    assert.equal(extensions.installExamples(), 0);
    const loaded = extensions.load();
    assert.deepEqual(loaded.errors, []);
    assert.deepEqual(loaded.skills.map((s) => s.name), ['compte_rendu', 'relecture_code']);
    assert.deepEqual([...loaded.tools.keys()], ['compter_mots']);
  });

  test('le modèle voit la compétence, la charge, et « /nom » marche aussi', async () => {
    const { app, engine } = newApp([call('use_skill', { name: 'compte_rendu' })]);
    const events = await converse(app, 'Fais un compte rendu');
    assert.match(engine.seen[0].messages[0].content, /compte_rendu : Transformer/);
    assert.ok(engine.seen[0].tools.some((t) => t.function.name === 'use_skill'));
    const result = events.find((e) => e.type === 'tool_result');
    assert.equal(result.status, 'ok');
    assert.match(result.result, /Points en suspens/);
    app.resetConversation();
    await converse(app, '/relecture_code app.js');
    assert.match(engine.seen.at(-1).messages[1].content, /Signale d’abord|Signale d'abord/);
    assert.match(engine.seen.at(-1).messages[1].content, /app\.js/);
  });

  test('un outil demande l’accord, montre sa commande, puis s’exécute', async () => {
    const { app } = newApp([call('compter_mots', { fichier: 'a b.txt' }), { content: 'ok' }, call('compter_mots', { fichier: 'a b.txt' })]);
    fs.writeFileSync(path.join(app.settings.workspace, 'a b.txt'), 'un deux trois\n');
    const refused = await converse(app, 'compte', false);
    assert.match(refused.find((e) => e.type === 'tool').command, /^node .*compter_mots\.js ".*a b\.txt"$/);
    assert.match(refused.find((e) => e.type === 'tool_result').result, /Refusé/);
    const allowed = await converse(app, 'compte', true);
    assert.match(allowed.find((e) => e.type === 'tool_result').result, /3 mots, 1 lignes/);
  });

  test('la politique « auto » demande quand même l’accord pour un outil ajouté', () => {
    const { app } = newApp([], { policy: 'auto' });
    const extra = extensions.load();
    assert.equal(app.needsApproval('compter_mots', extra), true);
    app.updateSettings({ policy: 'all' });
    assert.equal(app.needsApproval('compter_mots', extra), false);
  });

  test('les arguments du modèle ne sortent pas du dossier et ne s’exécutent pas', unix, async () => {
    writeTool('echo_texte', { parametres: { t: {} }, commande: ['echo', '{t}'] });
    const ws = workspace();
    const loaded = extensions.load();
    assert.throws(() => loaded.prepare('compter_mots', { fichier: '../../secret' }, ws), /Accès refusé/);
    assert.throws(() => loaded.prepare('echo_texte', { t: '--help' }, ws), /option/);
    const hostile = loaded.prepare('echo_texte', { t: 'a; touch pirate && $(touch pirate2)' }, ws);
    const done = await loaded.run(hostile, ws);
    assert.match(done.text, /a; touch pirate/);
    assert.deepEqual(fs.readdirSync(ws.root), []);
  });

  test('les définitions dangereuses ou mal écrites sont signalées et ignorées', () => {
    const bad = {
      shell: ['sh', '-c', 'cat {x}'], python: ['python3', '-c', 'print("{x}")'], cmd: ['cmd', '/c', 'echo', '{x}'],
      psh: ['powershell', '-Command', '{x}'], programme: ['{x}'], inconnu: ['echo', '{y}'],
    };
    for (const [name, commande] of Object.entries(bad)) writeTool(`bad_${name}`, { parametres: { x: {} }, commande });
    writeTool('read_file', { commande: ['echo'] });
    const loaded = extensions.load();
    assert.equal(loaded.errors.length, 7);
    assert.ok(![...loaded.tools.keys()].some((n) => n.startsWith('bad_') || n === 'read_file'));
  });
});

describe('Corrections', () => {
  test('le dossier personnel et les réglages d’ELY ne peuvent pas servir d’atelier', () => {
    for (const bad of [process.env.HOME, TMP, process.env.ELY_DATA_DIR, path.join(process.env.ELY_DATA_DIR, 'x')]) {
      assert.throws(() => new tools.Workspace(bad), /dossier de travail/i, bad);
    }
    new tools.Workspace(path.join(process.env.HOME, 'Documents'));
  });

  test('deux vidages de suite ne détruisent rien, et chacun se restaure à sa place', () => {
    const { app } = newApp([]);
    const one = path.join(TMP, 'un');
    const two = path.join(TMP, 'deux');
    app.updateSettings({ workspace: one });
    fs.writeFileSync(path.join(one, '.origine'), 'fichier à moi');
    const first = app.wipeWorkspace();
    app.updateSettings({ workspace: two });
    fs.writeFileSync(path.join(two, 'b'), 'B');
    const second = app.wipeWorkspace();
    assert.notEqual(first.token, second.token);
    app.restoreWorkspace(first.token);
    assert.equal(fs.readFileSync(path.join(one, '.origine'), 'utf8'), 'fichier à moi');
    app.restoreWorkspace(second.token);
    assert.equal(fs.readFileSync(path.join(two, 'b'), 'utf8'), 'B');
  });

  test('annuler n’écrase pas une modification faite depuis', async () => {
    const { app } = newApp([call('write_file', { path: 'n.txt', content: 'agent' })]);
    const events = await converse(app, 'écris', true);
    const file = path.join(app.settings.workspace, 'n.txt');
    fs.writeFileSync(file, 'mon travail');
    assert.throws(() => app.undoTool(events.find((e) => e.type === 'tool_result').id), /a changé/);
    assert.equal(fs.readFileSync(file, 'utf8'), 'mon travail');
  });

  test('restaurer la conversation restaure aussi « Annuler »', async () => {
    const { app } = newApp([call('write_file', { path: 'r.txt', content: 'x' })]);
    const events = await converse(app, 'écris', true);
    app.resetConversation();
    app.restoreConversation();
    app.undoTool(events.find((e) => e.type === 'tool_result').id);
    assert.equal(fs.existsSync(path.join(app.settings.workspace, 'r.txt')), false);
  });

  test('edit_file : fichiers Windows et marque BOM', async () => {
    const ws = workspace();
    const file = path.join(ws.root, 'w.txt');
    fs.writeFileSync(file, '\ufeffa\r\nb\r\n');
    assert.match(await tools.execute('edit_file', { path: 'w.txt', old_text: 'a\nb', new_text: 'c\nd' }, ws), /modifié/);
    assert.equal(fs.readFileSync(file, 'utf8'), '\ufeffc\r\nd\r\n');
  });

  test('statut réel : commande en échec, fichier commençant par « Erreur »', async () => {
    const ws = workspace();
    assert.equal((await tools.executeDetailed('run_command', { command: 'exit 3' }, ws)).ok, false);
    fs.writeFileSync(path.join(ws.root, 'log'), 'Erreur 404');
    assert.equal((await tools.executeDetailed('read_file', { path: 'log' }, ws)).ok, true);
  });

  test('un processus détaché ne bloque plus l’agent, et les accents restent entiers', unix, async () => {
    const ws = workspace();
    const start = Date.now();
    await tools.runCommand(ws, { command: 'node -e "require(\'child_process\').spawn(\'sleep\',[\'8\'],{detached:true,stdio:\'inherit\'}).unref()"' });
    assert.ok(Date.now() - start < 5000);
    const script = 'const b=Buffer.from(\'é\');process.stdout.write(b.subarray(0,1));setTimeout(()=>process.stdout.write(b.subarray(1)),150)';
    assert.match(await tools.runCommand(ws, { command: `node -e "${script}"` }), /\né$/);
  });

  test('de gros résultats d’outils tiennent dans le contexte', () => {
    const messages = [{ role: 'user', content: 'q' }, ...['a', 'b', 'c'].map((c) => ({ role: 'tool', content: c.repeat(12000) }))];
    trim(messages, 20000);
    assert.ok(messages.reduce((s, m) => s + m.content.length, 0) <= 20000);
    assert.equal(messages.at(-1).content.length, 12000);
  });
});
