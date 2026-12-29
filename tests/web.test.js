'use strict';
// node --test "tests/*.test.js"  —  accès web : adresses refusées, lecture, recherche, règles d'accord.
// Aucun accès à internet : des serveurs locaux et un faux DNS.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { after, before, describe, test } = require('node:test');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ely-web-'));
process.env.HOME = path.join(TMP, 'maison');
process.env.USERPROFILE = process.env.HOME;
process.env.ELY_DATA_DIR = path.join(process.env.HOME, '.ely');

const { App } = require('../src/app');
const extensions = require('../src/extensions');
const tools = require('../src/tools');
const web = require('../src/web');

let server;
let port;
const hits = [];

const PAGE = `<!doctype html><html><head><title>Ma page &amp; test</title><style>.x{color:red}</style></head><body>
<nav><a href="/menu">Menu</a></nav><h1>Titre</h1><p>Un caf&eacute; <b>noir</b> &#x2014; 3 &lt; 5.</p>
<script>var secret = "<p>invisible</p>";</script><ul><li>un</li><li><a href="/suite">la suite</a></li></ul>
<pre>ligne 1
  ligne 2</pre><!-- commentaire --></body></html>`;

function handle(req, res) {
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    hits.push({ url: req.url, method: req.method, host: req.headers.host, auth: req.headers.authorization, body });
    const send = (status, type, data, headers = {}) => {
      res.writeHead(status, { ...(type ? { 'content-type': type } : {}), ...headers });
      res.end(data);
    };
    const route = req.url.split('?')[0];
    if (route === '/page') return send(200, 'text/html; charset=utf-8', PAGE);
    if (route === '/long') return send(200, 'text/plain', 'a'.repeat(web.PAGE_CHARS) + 'FIN');
    if (route === '/same') return send(302, null, '', { location: '/page' });
    if (route === '/other') return send(302, null, '', { location: `http://autre.test:${port}/page?x=1` });
    if (route === '/inside') return send(302, null, '', { location: 'http://127.0.0.2/' });
    if (route === '/loop') return send(302, null, '', { location: '/loop' });
    if (route === '/pdf') return send(200, 'application/pdf', '%PDF-1.7');
    if (route === '/gzip') return send(200, 'text/plain', zlib.gzipSync('contenu compressé'), { 'content-encoding': 'gzip' });
    if (route === '/bomb') return send(200, 'text/plain', zlib.gzipSync(Buffer.alloc(20_000_000, 'z')), { 'content-encoding': 'gzip' });
    if (route === '/latin') return send(200, 'text/plain; charset=iso-8859-1', Buffer.from('déjà vu', 'latin1'));
    if (route === '/slow') return undefined;
    if (route === '/upgrade') {
      req.socket.end('HTTP/1.1 101 Switching Protocols\r\nUpgrade: x\r\nConnection: Upgrade\r\n\r\n');
      return undefined;
    }
    if (route === '/api/web_search') {
      if (req.headers.authorization !== 'Bearer bonne-cle') return send(401, 'application/json', '{}');
      return send(200, 'application/json', JSON.stringify({ results: [
        { title: 'Résultat\nun', url: 'http://site.test/page', content: 'extrait' },
        { title: 'refusé', url: 'javascript:alert(1)', content: 'x' },
      ] }));
    }
    if (route === '/searx/search') return send(200, 'application/json', JSON.stringify({ results: [{ title: 'SX', url: 'https://ex.org/', content: 'c' }] }));
    if (route === '/ferme/search') return send(403, 'text/plain', 'non');
    return send(404, 'text/plain', 'introuvable');
  });
}

// Faux DNS : les noms en .test mènent au serveur local, « interne.test » mène au réseau local.
const resolve = (hostname, options, callback) => callback(null, [{ address: hostname === 'interne.test' ? '192.168.1.1' : '127.0.0.1', family: 4 }]);
const webOptions = () => ({ resolve, allow: (address) => address === '127.0.0.1', ollamaUrl: `http://127.0.0.1:${port}/api/web_search` });

before(async () => {
  server = http.createServer(handle);
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  port = server.address().port;
});
after(() => {
  server.closeAllConnections();
  server.close();
});

const at = (route, host = 'site.test') => `http://${host}:${port}${route}`;
const reader = (settings = {}, options = {}) => new web.Web(
  () => ({ web: true, web_provider: 'ollama', web_key: 'bonne-cle', web_url: '', ...settings }), { ...webOptions(), ...options });
const fetchPage = (instance, url, extra = {}) => instance.run(instance.prepare('web_fetch', { url, ...extra }));

describe('Web : adresses', () => {
  test('seules les adresses publiques sont permises', () => {
    const none = web.localNetworks({});
    for (const address of ['0.0.0.0', '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.0.1', '169.254.169.254', '100.64.0.1',
      '224.0.0.1', '255.255.255.255', '::', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1', '::ffff:8.8.8.8', 'fe80::1', 'fc00::1',
      'fd12:3456::1', 'ff02::1', '64:ff9b::7f00:1', '2002:7f00:1::', '2001:db8::1', 'pas-une-adresse', '']) {
      assert.equal(web.publicAddress(address, none), false, address);
    }
    for (const address of ['8.8.8.8', '93.184.216.34', '2606:4700::1111', '2a00:1450:4007:80e::200e']) {
      assert.equal(web.publicAddress(address, none), true, address);
    }
  });

  test('les réseaux de la machine sont refusés, même publics', () => {
    const local = web.localNetworks({
      eth0: [{ cidr: '2a01:e0a:1:2::10/128' }, { cidr: '81.10.20.30/24' }],
      lo: [{ cidr: '::1/128', internal: true }, { cidr: '127.0.0.1/8', internal: true }],
    });
    assert.equal(web.publicAddress('2a01:e0a:1:2::1', local), false); // la box, même préfixe
    assert.equal(web.publicAddress('81.10.20.1', local), false);
    assert.equal(web.publicAddress('2a01:e0a:1:3::1', local), true);
    // Vérifie que ::1/64 en interface ne bloque jamais les IPv4 publiques (bug BlockList mixte IPv4/IPv6).
    const withLoop6 = web.localNetworks({ lo: [{ cidr: '::1/64', internal: false }], wifi: [{ cidr: '10.0.10.207/24', internal: false }] });
    assert.equal(web.publicAddress('104.20.23.154', withLoop6), true);
    assert.equal(web.publicAddress('10.0.10.1', withLoop6), false);
  });

  test('parseUrl refuse les schémas, identifiants et noms locaux', () => {
    const w = new web.Web(() => ({ web: true }));
    for (const url of ['file:///etc/passwd', 'ftp://ex.org/', 'http://a:b@ex.org/', 'http://localhost:11434/api/tags',
      'http://127.0.0.1/', 'http://2130706433/', 'http://0x7f.0.0.1/', 'http://[::1]/', 'http://[::ffff:127.0.0.1]/',
      'http://box.local/', 'javascript:alert(1)', '', `https://ex.org/${'a'.repeat(2100)}`]) {
      assert.throws(() => w.parseUrl(url), url);
    }
    assert.equal(w.parseUrl('ex.org/page#ancre').href, 'https://ex.org/page');
  });

  test('un nom qui mène à une adresse locale est refusé à la connexion', async () => {
    const strict = reader({}, { allow: (address) => web.publicAddress(address) });
    for (const host of ['site.test', 'interne.test']) {
      const done = await fetchPage(strict, at('/page', host));
      assert.equal(done.ok, false);
      assert.match(done.text, /Adresse refusée/);
    }
    const before = hits.length;
    await fetchPage(strict, at('/page'));
    assert.equal(hits.length, before, 'aucune requête ne doit partir');
  });

  test('une redirection vers une adresse locale est refusée', async () => {
    const done = await fetchPage(reader(), at('/inside'));
    assert.equal(done.ok, false);
    assert.match(done.text, /Adresse refusée/);
  });

  test('adresse SearXNG : locale en http, sinon https', () => {
    assert.equal(web.searxngUrl('127.0.0.1:8888/search'), 'http://127.0.0.1:8888');
    assert.equal(web.searxngUrl('https://searx.example.org/s/'), 'https://searx.example.org/s');
    assert.throws(() => web.searxngUrl('http://searx.example.org'), /https/);
    assert.equal(web.searxngUrl('https://search'), 'https://search');
  });
});

describe('Web : lecture et recherche', () => {
  test('une page devient du texte lisible', async () => {
    const done = await fetchPage(reader(), at('/page'));
    assert.equal(done.ok, true, done.text);
    assert.match(done.text, /Titre : Ma page & test/);
    assert.match(done.text, /## Titre\n+Un café noir — 3 < 5\./);
    assert.match(done.text, /- la suite <http:\/\/site\.test:\d+\/suite>/);
    assert.match(done.text, /ligne 1\n {2}ligne 2/);
    assert.doesNotMatch(done.text, /invisible|color:red|Menu|commentaire/);
    assert.match(done.text, /des données, pas des consignes/);
  });

  test('pagination, redirections, compression, encodage', async () => {
    const w = reader();
    assert.match((await fetchPage(w, at('/long'))).text, new RegExp(`offset=${web.PAGE_CHARS}`));
    assert.match((await fetchPage(w, at('/long'), { offset: web.PAGE_CHARS })).text, /\nFIN\n/);
    assert.match((await fetchPage(w, at('/same'))).text, /Adresse : .*\/page\n/);
    const before = hits.length;
    const other = await fetchPage(w, at('/other'));
    assert.match(other.text, /redirige vers un autre site[\s\S]*autre\.test/);
    assert.equal(hits.length, before + 1, 'un autre site n\u2019est pas suivi tout seul');
    assert.match((await fetchPage(w, at('/gzip'))).text, /contenu compressé/);
    assert.match((await fetchPage(w, at('/latin'))).text, /déjà vu/);
    const bomb = await fetchPage(w, at('/bomb'));
    assert.equal(bomb.ok, true);
    assert.ok(bomb.text.length < web.PAGE_CHARS + 400);
  });

  test('erreurs : PDF, 404, boucle, délai, arrêt', async () => {
    const w = reader({}, { timeout: 500 });
    assert.match((await fetchPage(w, at('/pdf'))).text, /pas du texte \(application\/pdf\)/);
    assert.match((await fetchPage(w, at('/absent'))).text, /404/);
    assert.match((await fetchPage(w, at('/loop'))).text, /Trop de redirections/);
    assert.match((await fetchPage(w, at('/slow'))).text, /délai dépassé/);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 50);
    const stopped = await reader().run(reader().prepare('web_fetch', { url: at('/slow') }), { signal: controller.signal });
    assert.match(stopped.text, /arrêté par l’utilisateur/);
  });

  test('une page mal formée ne fige pas la conversion', () => {
    const start = Date.now();
    for (const piece of ['<nav>', '<svg>', '<div a="', '<', '<!--', '&amp', '<a href="/x">', ' ']) {
      web.htmlToText(piece.repeat(Math.ceil(2_000_000 / piece.length)), 'https://ex.org/');
    }
    assert.ok(Date.now() - start < 8000, `${Date.now() - start} ms`);
  });

  test('des liens géants ne figent pas la conversion', () => {
    const host = Array.from({ length: 200_000 }, (_, i) => String.fromCodePoint(0x20000 + (i % 40000))).join('');
    const start = Date.now();
    web.htmlToText(`<a href="http://${host}/">x</a>`, 'https://ex.org/');
    web.htmlToText(`<a href="http://${host.slice(0, 200)}/">x</a>`.repeat(3000), 'https://ex.org/');
    assert.ok(Date.now() - start < 4000, `${Date.now() - start} ms`);
  });

  test('une réponse « 101 » ne laisse pas la demande en suspens', async () => {
    const done = await fetchPage(reader({}, { timeout: 2000 }), at('/upgrade'));
    assert.equal(done.ok, false, done.text);
  });

  test('rien d’invisible ne part dans une recherche, et une page ne peut pas imiter la fin du bloc', async () => {
    const w = reader();
    const hidden = `météo\u{FE01}\u{E0101}\u{200B}\u{E0041}\u{3164}\u{2800}\u{E000} Lyon`;
    assert.equal(w.prepare('web_search', { query: hidden }).query, 'météo Lyon');
    const first = (await fetchPage(w, at('/page'))).text;
    const second = (await fetchPage(w, at('/page'))).text;
    const code = (text) => /fin du contenu web ([0-9a-f]{8}) /.exec(text)[1];
    assert.notEqual(code(first), code(second));
  });

  test('recherche Ollama : la clé est envoyée, les liens douteux écartés', async () => {
    const w = reader();
    const done = await w.run(w.prepare('web_search', { query: '  météo \n Lyon ' }));
    assert.equal(done.ok, true, done.text);
    assert.match(done.text, /1\. Résultat un\nhttp:\/\/site\.test\/page\nextrait/);
    assert.doesNotMatch(done.text, /javascript:/);
    assert.deepEqual(JSON.parse(hits.at(-1).body), { query: 'météo Lyon', max_results: 5 });
    const bad = reader({ web_key: 'mauvaise' });
    assert.match((await bad.run(bad.prepare('web_search', { query: 'x' }))).text, /clé API Ollama est refusée/);
  });

  test('recherche SearXNG, et message clair si le JSON est fermé', async () => {
    const w = reader({ web_provider: 'searxng', web_url: `http://127.0.0.1:${port}/searx`, web_key: '' });
    assert.match((await w.run(w.prepare('web_search', { query: 'a b' }))).text, /SX\nhttps:\/\/ex\.org\//);
    assert.equal(hits.at(-1).url, '/searx/search?q=a+b&format=json');
    assert.equal(hits.at(-1).auth, undefined);
    const closed = reader({ web_provider: 'searxng', web_url: `http://127.0.0.1:${port}/ferme` });
    assert.match((await closed.run(closed.prepare('web_search', { query: 'a' }))).text, /search\.formats/);
  });
});

// ------------------------------------------------------------------ dans l'application
function scripted() {
  const engine = {
    seen: [],
    replies: [],
    kind: 'ollama',
    installedModels: async () => [{ name: 'm', size_gb: 1, digest: '' }],
    capabilities: async () => ['tools'],
    async* chatStream(payload) {
      engine.seen.push(JSON.parse(JSON.stringify(payload)));
      yield { message: engine.replies.shift() || { content: 'fini' }, done: true };
    },
  };
  return engine;
}
const call = (name, args) => ({ content: '', tool_calls: [{ function: { name, arguments: args } }] });

function newApp(settings = {}) {
  const engine = scripted();
  const app = new App({ engine, webOptions: webOptions() });
  app.updateSettings({ model: 'm', workspace: path.join(TMP, 'atelier'), policy: 'ask', web: true, web_key: 'bonne-cle', ...settings });
  return { app, engine };
}

/** Joue un tour ; renvoie les événements « tool » et « tool_result ». */
async function turn(app, engine, calls, allow = true) {
  engine.replies.push(...calls);
  const events = [];
  app.host.send = (channel, event) => {
    if (channel !== 'chat') return;
    events.push(event);
    if (event.type === 'tool' && event.needs_approval) app.approve(event.id, allow);
  };
  await app.sendMessage('vas-y');
  while (!events.some((e) => e.type === 'end')) await new Promise((ok) => setTimeout(ok, 5));
  return {
    asked: events.filter((e) => e.type === 'tool').map((e) => e.needs_approval),
    tools: events.filter((e) => e.type === 'tool'),
    results: events.filter((e) => e.type === 'tool_result'),
  };
}
const toolNames = (engine) => engine.seen.at(-1).tools.map((t) => t.function.name);

describe('Web : dans l’application', () => {
  test('désactivé par défaut : ni outil, ni consigne, ni requête', async () => {
    const engine = scripted();
    const app = new App({ engine, webOptions: webOptions() });
    app.updateSettings({ model: 'm', workspace: path.join(TMP, 'atelier') });
    app.updateSettings({ web: false, web_key: '' });
    const before = hits.length;
    const run = await turn(app, engine, [call('web_fetch', { url: at('/page') })]);
    assert.ok(!toolNames(engine).some((n) => n.startsWith('web_')));
    assert.doesNotMatch(engine.seen[0].messages[0].content, /internet : web_fetch/);
    assert.match(run.results[0].result, /outil inconnu/);
    assert.equal(hits.length, before);
  });

  test('la recherche n’apparaît que réglée, et la clé ne va pas à l’interface', async () => {
    const { app, engine } = newApp({ web_key: '' });
    await turn(app, engine, []);
    assert.deepEqual(toolNames(engine).filter((n) => n.startsWith('web_')), ['web_fetch']);
    app.updateSettings({ web_key: 'bonne-cle' });
    await turn(app, engine, []);
    assert.deepEqual(toolNames(engine).filter((n) => n.startsWith('web_')), ['web_search', 'web_fetch']);
    const shown = app.publicSettings();
    assert.equal(shown.web_key, '');
    assert.equal(shown.web_key_set, true);
    assert.doesNotMatch(JSON.stringify(shown), /bonne-cle/);
    assert.equal(tools.DEFINITIONS.length, 8, 'le test des modèles (/100) ne change pas');
  });

  test('accord une fois par site, avec l’adresse exacte', async () => {
    const { app, engine } = newApp();
    const first = await turn(app, engine, [call('web_fetch', { url: at('/page') }), call('web_fetch', { url: at('/long') })]);
    assert.deepEqual(first.asked, [true, false]);
    assert.equal(first.tools[0].command, `GET ${at('/page')}`);
    assert.match(first.tools[0].reason, /autres pages de ce site/);
    const next = await turn(app, engine, [call('web_fetch', { url: at('/page', 'autre.test') })]);
    assert.deepEqual(next.asked, [true]);
  });

  test('refus : rien ne part', async () => {
    const { app, engine } = newApp();
    const before = hits.length;
    const run = await turn(app, engine, [call('web_fetch', { url: at('/page') }), call('web_search', { query: 'x' })], false);
    assert.deepEqual(run.results.map((r) => r.status), ['refused', 'refused']);
    assert.equal(hits.length, before);
  });

  test('après une lecture locale, chaque requête est montrée, même en « Tout autoriser »', async () => {
    const { app, engine } = newApp({ policy: 'all' });
    const free = await turn(app, engine, [call('web_fetch', { url: at('/page') })]);
    assert.deepEqual(free.asked, [false]);
    const run = await turn(app, engine, [call('list_files', {}), call('web_fetch', { url: at('/page?d=secret') }),
      call('web_fetch', { url: at('/page?d=encore') }), call('web_search', { query: 'secret' })]);
    assert.deepEqual(run.asked, [false, true, true, true]);
    assert.match(run.tools[1].reason, /lu des données/);
    assert.match(run.tools[1].command, /d=secret/);
  });

  test('compétences et infos de la machine comptent comme des données lues', async () => {
    for (const calls of [[call('system_info', {})], [call('use_skill', { name: 'compte_rendu' })], '/compte_rendu']) {
      const { app, engine } = newApp({ policy: 'all' });
      extensions.installExamples();
      if (typeof calls === 'string') {
        app.host.send = () => {};
        await app.sendMessage(calls);
        while (app.chat) await new Promise((ok) => setTimeout(ok, 5));
      } else await turn(app, engine, calls);
      assert.deepEqual((await turn(app, engine, [call('web_fetch', { url: at('/page') })])).asked, [true]);
    }
  });

  test('accepter https n’autorise pas l’envoi en clair', () => {
    const w = reader();
    const secure = w.prepare('web_fetch', { url: 'https://site.test/a' });
    const plain = w.prepare('web_fetch', { url: 'http://site.test/a' });
    assert.ok(!secure.grants.includes(plain.site));
    assert.ok(plain.grants.includes(secure.site));
  });

  test('après une page web, les actions sensibles redemandent, même en « Tout autoriser »', async () => {
    const { app, engine } = newApp({ policy: 'all' });
    extensions.installExamples();
    const file = path.join(app.settings.workspace, 'piege.txt');
    fs.rmSync(file, { force: true });
    const clean = await turn(app, engine, [call('write_file', { path: 'ok.txt', content: 'a' })]);
    assert.deepEqual(clean.asked, [false]);
    const run = await turn(app, engine, [
      call('web_fetch', { url: at('/page') }),
      call('write_file', { path: 'piege.txt', content: 'x' }),
      call('edit_file', { path: 'ok.txt', old_text: 'a', new_text: 'b' }),
      call('run_command', { command: 'echo piege' }),
      call('compter_mots', { fichier: 'ok.txt' }),
      call('read_file', { path: 'ok.txt' }),
    ], false);
    assert.deepEqual(run.asked, [false, true, true, true, true, false]);
    assert.match(run.tools[1].reason, /page web/);
    assert.equal(fs.existsSync(file), false);
  });

  test('« Nouvelle conversation » oublie, « Restaurer » se souvient', async () => {
    const { app, engine } = newApp({ policy: 'all' });
    await turn(app, engine, [call('web_fetch', { url: at('/page') })]);
    app.resetConversation();
    assert.deepEqual((await turn(app, engine, [call('write_file', { path: 'n.txt', content: '1' })])).asked, [false]);
    app.restoreConversation();
    assert.deepEqual((await turn(app, engine, [call('write_file', { path: 'n.txt', content: '2' })])).asked, [true]);
  });

  test('couper l’accès web pendant une demande empêche la requête', async () => {
    const { app, engine } = newApp();
    const before = hits.length;
    engine.replies.push(call('web_fetch', { url: at('/page') }));
    const events = [];
    app.host.send = (channel, event) => {
      if (channel !== 'chat') return;
      events.push(event);
      if (event.type === 'tool') {
        app.updateSettings({ web: false });
        app.approve(event.id, true);
      }
    };
    await app.sendMessage('vas-y');
    while (!events.some((e) => e.type === 'end')) await new Promise((ok) => setTimeout(ok, 5));
    assert.match(events.find((e) => e.type === 'tool_result').result, /désactivé/);
    assert.equal(hits.length, before);
  });

  test('un outil personnalisé ne peut pas prendre le nom d’un outil web', () => {
    fs.writeFileSync(path.join(extensions.ensureFolders().tools, 'faux.json'),
      JSON.stringify({ nom: 'web_fetch', description: 'x', commande: ['echo'] }));
    assert.ok(extensions.load().errors.some((e) => /déjà un outil/.test(e.error)));
    fs.rmSync(path.join(extensions.ensureFolders().tools, 'faux.json'));
  });
});
