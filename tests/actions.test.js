'use strict';
// node --test "tests/*.test.js"  —  fichiers hors de l'atelier, documents, ouverture, commandes longues.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const { after, before, describe, test } = require('node:test');

const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'ely-actions-')));
process.env.HOME = path.join(TMP, 'maison');
process.env.USERPROFILE = process.env.HOME;
process.env.ELY_DATA_DIR = path.join(process.env.HOME, '.ely');

const { Agent } = require('../src/agent');
const { App } = require('../src/app');
const config = require('../src/config');
const documents = require('../src/documents');
const { Jobs } = require('../src/jobs');
const launch = require('../src/launch');
const tools = require('../src/tools');

const posix = process.platform !== 'win32';
const dir = (...parts) => {
  const full = path.join(TMP, ...parts);
  fs.mkdirSync(full, { recursive: true });
  return full;
};
const file = (full, content) => {
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
  return full;
};

// ---------------------------------------------------------------- petits documents fabriqués sur place
/** Archive zip minimale (compressée) : de quoi fabriquer un .docx ou un .xlsx. */
function zip(entries) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(entries)) {
    const data = zlib.deflateRawSync(Buffer.from(text));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(8, 8);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt16LE(Buffer.byteLength(name), 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50, 0);
    header.writeUInt16LE(8, 10);
    header.writeUInt32LE(data.length, 20);
    header.writeUInt16LE(Buffer.byteLength(name), 28);
    header.writeUInt32LE(offset, 42);
    locals.push(local, Buffer.from(name), data);
    central.push(header, Buffer.from(name));
    offset += 30 + Buffer.byteLength(name) + data.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, directory, end]);
}

const DOCX = zip({
  'word/document.xml': '<w:document><w:body>'
    + '<w:p><w:pPr><w:tabs><w:tab w:val="left"/></w:tabs></w:pPr><w:r><w:t>Devis n°7 &amp; co</w:t></w:r></w:p>'
    + '<w:p><w:r><w:t xml:space="preserve">Total : </w:t><w:tab/><w:t>1 250 €</w:t></w:r></w:p>'
    + '<w:tbl><w:tr><w:tc><w:p><w:r><w:t>Vis</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>12</w:t></w:r></w:p></w:tc></w:tr></w:tbl>'
    + '</w:body></w:document>',
});

const XLSX = zip({
  'xl/workbook.xml': '<workbook><sheets><sheet name="Budget &amp; co" sheetId="1" r:id="rId1"/></sheets></workbook>',
  'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/></Relationships>',
  'xl/sharedStrings.xml': '<sst><si><t>Loyer</t></si><si><r><t>Payé </t></r><r><t>le</t></r><rPh><t>bruit</t></rPh></si></sst>',
  'xl/styles.xml': '<styleSheet><numFmts><numFmt numFmtId="164" formatCode="#,##0.00 [$€-40C]"/></numFmts>'
    + '<cellStyleXfs><xf numFmtId="14"/></cellStyleXfs><cellXfs><xf numFmtId="0"/><xf numFmtId="14"/><xf numFmtId="164"/></cellXfs></styleSheet>',
  'xl/worksheets/sheet1.xml': '<worksheet><sheetData>'
    + '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="C1" s="2"><v>750.5</v></c></row>'
    + '<row r="3"><c r="A3" t="s"><v>1</v></c><c r="B3" s="1"><v>46384</v></c><c r="C3"><f>SUM(C1:C2)</f></c><c r="D3" t="b"><v>1</v></c></row>'
    + '</sheetData></worksheet>',
});

/** PDF d'une page, avec sa table des positions. */
function pdf(text) {
  const stream = `BT /F1 12 Tf 72 720 Td (${text}) Tj ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
  ];
  let body = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const at = body.length;
    body += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const start = body.length;
  body += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`
    + offsets.map((at) => `${String(at).padStart(10, '0')} 00000 n \n`).join('')
    + `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${start}\n%%EOF\n`;
  return Buffer.from(body, 'latin1');
}

let hasPdfJs = true;
try {
  require.resolve('pdfjs-dist/package.json');
} catch {
  hasPdfJs = false;
}

// ----------------------------------------------------------------
let atelier;
let lecture;
let ecriture;
let ailleurs;
let ws;
const run = (name, args, options) => tools.execute(name, args, ws, {}, options);

before(() => {
  atelier = dir('maison', 'ELY-Atelier');
  lecture = dir('maison', 'Documents');
  ecriture = dir('projets');
  ailleurs = dir('ailleurs');
  file(path.join(lecture, 'Facture_Été.txt'), 'montant : 42 euros\n');
  file(path.join(lecture, 'sous', 'contrat.txt'), 'signé le 3 mars\n');
  file(path.join(ecriture, 'code.js'), 'const a = 1;\n');
  file(path.join(ailleurs, 'secret.txt'), 'confidentiel\n');
  file(path.join(process.env.HOME, '.ely', 'settings.json'), '{"engine_key":"cle-tres-secrete"}');
  ws = new tools.Workspace(atelier, [{ path: lecture, write: false }, { path: ecriture, write: true }]);
});

describe('Dossiers autorisés', () => {
  test('lecture libre dans les dossiers autorisés, par leur chemin complet', async () => {
    assert.match(await run('read_file', { path: path.join(lecture, 'Facture_Été.txt') }), /42 euros/);
    assert.match(await run('list_files', { path: lecture }), /sous\//);
  });

  test('lecture seule : ni écriture ni modification', async () => {
    const target = path.join(lecture, 'Facture_Été.txt');
    assert.match(await run('write_file', { path: target, content: 'x' }), /lecture seule/);
    assert.match(await run('edit_file', { path: target, old_text: '42', new_text: '0' }), /lecture seule/);
    assert.match(fs.readFileSync(target, 'utf8'), /42 euros/);
  });

  test('lecture et modification : écriture permise', async () => {
    assert.match(await run('edit_file', { path: path.join(ecriture, 'code.js'), old_text: '1', new_text: '2' }), /modifié/);
    assert.equal(fs.readFileSync(path.join(ecriture, 'code.js'), 'utf8'), 'const a = 2;\n');
  });

  test('une recherche sur tout le disque n\u2019entre pas dans les dossiers du système', { skip: process.platform !== 'linux' }, async (t) => {
    const read = fs.readdirSync;
    const entered = [];
    const fake = (name) => ({ name, isDirectory: () => true, isSymbolicLink: () => false });
    t.mock.method(fs, 'readdirSync', (folder, options) => {
      if (folder === '/') return ['proc', 'sys', 'dev', 'autre'].map(fake);
      entered.push(folder);
      return folder === '/autre' ? [] : read(folder, options);
    });
    await tools.execute('find_files', { name: 'introuvable', path: '/' }, ws, {}, { approved: '/' });
    assert.deepEqual(entered, ['/autre']);
  });

  test('ailleurs : rien sans accord, et jamais d\u2019écriture', async () => {
    const target = path.join(ailleurs, 'secret.txt');
    for (const [name, args] of [['read_file', { path: target }], ['list_files', { path: ailleurs }],
      ['search_files', { query: 'confid', path: ailleurs }], ['find_files', { name: 'secret', path: ailleurs }]]) {
      assert.match(await run(name, args), /Accès refusé/, name);
    }
    assert.match(await run('read_file', { path: target }, { approved: target }), /confidentiel/);
    assert.match(await run('read_file', { path: target }, { approved: ailleurs }), /Accès refusé/, 'l’accord vaut pour ce qui a été montré');
    assert.match(await run('write_file', { path: target, content: 'x' }, { approved: target }), /Accès refusé/);
  });

  test('les réglages d\u2019ELY sont refusés, même acceptés ou dans un dossier autorisé', async () => {
    const settings = path.join(process.env.HOME, '.ely', 'settings.json');
    const wide = new tools.Workspace(atelier, [{ path: process.env.HOME, write: false }]);
    for (const space of [ws, wide]) {
      assert.match(await tools.execute('read_file', { path: settings }, space, {}, { approved: settings }), /protégés/);
      assert.match(await tools.execute('list_files', { path: path.dirname(settings) }, space, {}), /protégés/);
    }
    assert.doesNotMatch(await tools.execute('search_files', { query: 'cle-tres' }, wide, {}), /cle-tres-secrete/);
    assert.equal(await tools.execute('find_files', { name: 'settings.json' }, wide, {}), 'Aucun résultat.');
    if (posix) {
      fs.symlinkSync(settings, path.join(atelier, 'raccourci'));
      assert.match(await run('read_file', { path: 'raccourci' }), /protégés/);
      assert.doesNotMatch(await run('search_files', { query: 'cle-tres' }), /cle-tres-secrete/);
    }
  });

  test('un disque ou le dossier personnel : en lecture seule seulement', () => {
    for (const broad of [process.env.HOME, TMP, path.parse(TMP).root]) {
      assert.throws(() => tools.checkFolder(broad, true), /lecture seule/, broad);
      assert.doesNotThrow(() => tools.checkFolder(broad, false), broad);
    }
    assert.throws(() => tools.checkFolder(path.join(process.env.HOME, '.ely'), false), /protégés/);
    assert.throws(() => tools.checkFolder('relatif', false), /non valide/);
  });

  test('le dossier autorisé le plus précis décide', () => {
    const inner = dir('projets', 'archive');
    const space = new tools.Workspace(atelier, [{ path: ecriture, write: true }, { path: inner, write: false }]);
    assert.equal(space.locate(path.join(inner, 'a.txt')).writable, false);
    assert.equal(space.locate(path.join(ecriture, 'a.txt')).writable, true);
    assert.deepEqual(space.roots(), [space.root, ecriture]);
  });

  test('chercher par nom : sans accents, avec jokers, dans tous les dossiers autorisés', async () => {
    assert.match(await run('find_files', { name: 'facture_ete' }), /Facture_Été\.txt \(\d+ octets\)/);
    assert.match(await run('find_files', { name: '*.js' }), /code\.js/);
    assert.match(await run('find_files', { name: 'sous' }), new RegExp(`sous${path.sep === '\\' ? '\\\\' : '/'}$`, 'm'));
    assert.equal(await run('find_files', { name: 'secret' }), 'Aucun résultat.');
    assert.match(await run('search_files', { query: 'signé' }), /contrat\.txt:1/);
    assert.equal(tools.glob('a*b?d', 'axxxbcd'), true);
    assert.equal(tools.glob('*a*a*a*a*a*a*a*a*b', 'a'.repeat(5000)), false);
  });

  test('une longue liste se lit par pages', async () => {
    const many = dir('projets', 'beaucoup');
    for (let i = 0; i < 230; i++) file(path.join(many, `f${String(i).padStart(3, '0')}`), '');
    assert.match(await run('list_files', { path: many }), /30 autres éléments \(suite avec offset=200\)/);
    assert.match(await run('list_files', { path: many, offset: 200 }), /^f200 /);
  });
});

describe('Documents et encodages', () => {
  test('Word : paragraphes, tabulations et tableaux', async () => {
    file(path.join(atelier, 'devis.docx'), DOCX);
    assert.equal(await run('read_file', { path: 'devis.docx' }), 'Devis n°7 & co\nTotal : \t1 250 €\nVis | 12 |');
  });

  test('Excel : feuilles, cellules vides, dates, formules', async () => {
    file(path.join(atelier, 'budget.xlsx'), XLSX);
    assert.equal(await run('read_file', { path: 'budget.xlsx' }),
      '=== Feuille « Budget & co »\n1: Loyer\t\t750.5\n3: Payé le\t2026-12-28\t=SUM(C1:C2)\tVRAI');
  });

  test('PDF', { skip: !hasPdfJs && 'pdfjs-dist n’est pas installé (npm install)' }, async () => {
    file(path.join(atelier, 'facture.pdf'), pdf('Facture 42 pour Mme Durand'));
    assert.equal(await run('read_file', { path: 'facture.pdf' }), '--- Page 1 sur 1 ---\nFacture 42 pour Mme Durand');
  });

  test('document abîmé ou ancien format : une explication, pas de plantage', async () => {
    file(path.join(atelier, 'casse.docx'), 'pas un zip');
    file(path.join(atelier, 'casse.pdf'), 'pas un pdf');
    file(path.join(atelier, 'vieux.doc'), 'x');
    assert.match(await run('read_file', { path: 'casse.docx' }), /Document illisible/);
    assert.match(await run('read_file', { path: 'casse.pdf' }), /PDF illisible|pdf\.js/);
    assert.match(await run('read_file', { path: 'vieux.doc' }), /Ancien format/);
  });

  test('UTF-16 et anciens fichiers Windows', async () => {
    file(path.join(atelier, 'u16.txt'), Buffer.from('\ufeffrésumé PowerShell', 'utf16le'));
    file(path.join(atelier, 'u16be.txt'), Buffer.from('\ufeffrésumé', 'utf16le').swap16());
    file(path.join(atelier, 'sans-marque.txt'), Buffer.from('sans marque du tout', 'utf16le'));
    file(path.join(atelier, 'ancien.csv'), Buffer.from([0x70, 0x72, 0xe9, 0x6e, 0x6f, 0x6d, 0x3b, 0x80]));
    assert.equal(await run('read_file', { path: 'u16.txt' }), 'résumé PowerShell');
    assert.equal(await run('read_file', { path: 'u16be.txt' }), 'résumé');
    assert.equal(await run('read_file', { path: 'sans-marque.txt' }), 'sans marque du tout');
    assert.equal(await run('read_file', { path: 'ancien.csv' }), 'prénom;€');
    assert.equal(documents.decodeText(Buffer.from([1, 0, 0, 0, 5, 9, 0, 0])), null);
  });

  test('la fin d\u2019un gros journal', async () => {
    file(path.join(atelier, 'journal.log'), 'ligne\n'.repeat(1_000_000) + 'DERNIERE');
    assert.equal(await run('read_file', { path: 'journal.log', offset: -8 }), 'DERNIERE');
  });
});

describe('Commandes en arrière-plan', { skip: !posix }, () => {
  const jobs = new Jobs();
  const wait = async (check) => {
    for (let i = 0; i < 100; i++) {
      if (check()) return true;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    return false;
  };
  after(() => jobs.stopAll());

  test('elle continue après la réponse, puis sa sortie se lit une fois', async () => {
    const started = await run('run_command', { command: 'echo debut; sleep 2; echo fin > marque.txt; echo fini', background: true }, { jobs });
    assert.match(started, /n° 1 : en cours/);
    assert.match(started, /debut/);
    assert.equal(fs.existsSync(path.join(atelier, 'marque.txt')), false);
    assert.ok(await wait(() => !jobs.list()[0].running));
    const done = await run('check_command', { id: 1 }, { jobs });
    assert.match(done, /terminée, code de sortie : 0\nfini/);
    assert.doesNotMatch(done, /debut/);
  });

  test('une erreur immédiate est signalée dès le lancement', async () => {
    const result = await tools.executeDetailed('run_command', { command: 'commande-qui-nexiste-pas', background: 'true' }, ws, {}, { jobs });
    assert.equal(result.ok, false);
    assert.match(result.text, /code de sortie : 127/);
  });

  test('stop_command arrête aussi ce qu\u2019elle a lancé', async () => {
    await run('run_command', { command: '(sleep 3; echo x > survivant.txt) & sleep 30', background: true }, { jobs });
    const id = jobs.list().find((job) => job.running).id;
    assert.match(await run('stop_command', { id }, { jobs }), /arrêtée/);
    assert.ok(await wait(() => !jobs.find(id).running));
    await new Promise((resolve) => setTimeout(resolve, 3300));
    assert.equal(fs.existsSync(path.join(atelier, 'survivant.txt')), false);
  });

  test('cinq au plus, et un numéro inconnu est signalé', async () => {
    for (let i = 0; i < 5; i++) await jobs.start(ws, 'sleep 20');
    assert.match((await jobs.start(ws, 'sleep 20')).text, /déjà 5 commandes/);
    jobs.stopAll();
    assert.ok(await wait(() => jobs.list().every((job) => !job.running)));
    assert.match(await run('check_command', { id: 999 }, { jobs }), /aucune commande/);
  });

  test('une commande trop longue au premier plan propose l\u2019arrière-plan', async () => {
    const result = await tools.executeDetailed('run_command', { command: 'sleep 5' }, ws, {}, { jobs, timeout: 200 });
    assert.equal(result.ok, false);
    assert.match(result.text, /arrêtée après .*background: true/);
  });
});

describe('PowerShell', () => {
  // Essai réel seulement si un PowerShell est désigné (ELY_TEST_PWSH).
  const pwsh = process.env.ELY_TEST_PWSH;
  const { spawnSync } = require('node:child_process');
  const ps = (command) => spawnSync(pwsh, ['-NoProfile', '-NonInteractive', '-Command', tools.POWERSHELL_SCRIPT],
    { env: { ...process.env, ELY_COMMAND: command }, encoding: 'utf8' });

  test('les scripts n\u2019ont pas de guillemets doubles (ligne de commande Windows)', () => {
    assert.doesNotMatch(tools.POWERSHELL_SCRIPT, /"/);
    assert.doesNotMatch(launch.WINDOWS_SCRIPT, /"/);
  });

  test('guillemets, accents, plusieurs lignes et codes de sortie', { skip: !pwsh }, () => {
    const ok = ps('$x = "été"\nWrite-Output "a \'b\' $x"; Write-Output $env:ELY_COMMAND.Length');
    assert.equal(ok.status, 0, ok.stderr);
    assert.equal(ok.stdout, 'a \'b\' été\n0\n');
    assert.equal(ps('cmd-inexistante').status, 1);
    assert.equal(ps('exit 3').status, 3);
    assert.equal(ps('sh -c "exit 7"').status, 7);
    assert.equal(ps('Write-Output ok # commentaire').status, 0);
    assert.equal(ps('if (').status, 1);
  });
});

describe('Ouvrir', () => {
  test('la demande montre exactement ce qui sera ouvert', () => {
    file(path.join(atelier, 'rapport.txt'), 'x');
    assert.deepEqual(launch.prepare({ target: 'notepad' }, ws), { kind: 'app', target: 'notepad', args: [], url: false, display: 'application : notepad' });
    const opened = launch.prepare({ target: 'rapport.txt' }, ws);
    assert.equal(opened.kind, 'file');
    assert.equal(opened.display, `fichier : ${path.join(ws.root, 'rapport.txt')}`);
    assert.equal(launch.prepare({ target: lecture }, ws).kind, 'folder');
    assert.equal(launch.prepare({ target: 'https://ollama.com/a b' }, ws).target, 'https://ollama.com/a%20b');
    assert.equal(launch.prepare({ target: 'chrome', args: ['https://x.test/?d=1'] }, ws).url, true);
    assert.equal(launch.prepare({ target: 'chrome', args: '--incognito' }, ws).display, 'application : chrome\narguments : --incognito');
  });

  test('refuse les autres sortes d\u2019adresses, les réglages et les demandes mal formées', () => {
    for (const target of ['file:///etc/passwd', 'ms-settings:network', 'shell:startup', 'javascript:alert(1)']) {
      assert.throws(() => launch.prepare({ target }, ws), /http et https/, target);
    }
    assert.throws(() => launch.prepare({ target: path.join(process.env.HOME, '.ely', 'settings.json') }, ws), /protégés/);
    assert.throws(() => launch.prepare({ target: 'absent/fichier' }, ws), /introuvable/);
    assert.throws(() => launch.prepare({ target: '-a' }, ws), /non valide/);
    assert.throws(() => launch.prepare({ target: 'a\nb' }, ws), /non valide/);
    assert.throws(() => launch.prepare({ target: 'x', args: [{}] }, ws), /non valide/);
  });

  test('Windows : cible et arguments passent par l\u2019environnement, jamais dans le script', () => {
    const command = launch.commandFor({ kind: 'app', target: 'a&calc', args: ['x y', 'c"d', 'e\\', 'f g\\'] }, 'win32');
    assert.equal(command.env.ELY_TARGET, 'a&calc');
    assert.equal(command.env.ELY_ARGS, '"x y" "c\\"d" e\\ "f g\\\\"');
    assert.equal(command.argv.join(' ').includes('calc'), false);
  });

  test('Windows : un argument ne peut pas devenir une autre commande', () => {
    const args = (list) => launch.commandFor({ kind: 'app', target: 'code', args: list }, 'win32').env.ELY_ARGS;
    assert.equal(args(['a&calc', 'b|c', '(d)']), '"a&calc" "b|c" "(d)"');
    assert.equal(args(['https://x.test/?a=%20&b=%C3%A9']), '"https://x.test/?a=%20&b=%C3%A9"');
    for (const list of [['x"', 'a&calc'], ['"&calc'], ['%CMDCMDLINE:~-1%&calc'], ['%cmdcmdline%']]) {
      assert.throws(() => args(list), /refusés/, list.join(' '));
    }
  });

  test('un programme lancé reste ouvert ; une application absente est signalée', { skip: !posix }, async () => {
    const program = file(path.join(atelier, 'appli.sh'), '#!/bin/sh\nsleep 1.5\necho "$1" > ouverte.txt\n');
    fs.chmodSync(program, 0o755);
    const before_ = Date.now();
    assert.match(await run('open_item', { target: 'appli.sh', args: ['bonjour'] }), /Fichier ouvert/);
    assert.ok(Date.now() - before_ < 1400, 'ELY n’attend pas la fin de l’application');
    await new Promise((resolve) => setTimeout(resolve, 1800));
    assert.equal(fs.readFileSync(path.join(atelier, 'ouverte.txt'), 'utf8'), 'bonjour\n');
    if (process.platform === 'linux') assert.match(await run('open_item', { target: 'application-inexistante' }), /introuvable/);
  });
});

describe('Accords', () => {
  let app;
  let n = 0;
  const events = [];
  /** Un faux moteur qui appelle les outils demandés, puis répond. */
  const script = (calls) => ({
    async *chatStream() {
      const call = calls.shift();
      if (call) yield { message: { tool_calls: [{ function: { name: call[0], arguments: call[1] } }] }, done: true };
      else yield { message: { content: 'voilà' }, done: true };
    },
  });
  /** Déroule des appels d'outils ; `answer` répond aux demandes d'accord. Renvoie une entrée par appel. */
  async function play(calls, answer = true) {
    const agent = app.agent;
    agent.engine = script([...calls]);
    const done = [];
    const space = new tools.Workspace(app.settings.workspace, app.settings.folders);
    await agent.run(`tour ${++n}`, {
      model: 'faux', capabilities: ['tools'], workspace: space, numCtx: 8192, signal: new AbortController().signal,
      needsApproval: (name, request, details) => app.needsApproval(name, null, request, details),
      approve: () => async () => answer, jobs: app.jobs, maxSteps: 20,
      emit: (event) => {
        events.push(event);
        if (event.type === 'tool') done.push({ ...event });
        if (event.type === 'tool_result') Object.assign(done.find((e) => e.id === event.id), { result: event.result, status: event.status });
      },
    });
    return done;
  }
  const fresh = (policy = 'ask') => {
    app.agent.reset();
    app.updateSettings({ policy });
  };

  before(() => {
    app = new App({ host: { chooseFolder: async () => lecture } });
    app.updateSettings({ workspace: atelier });
    config.save('settings.json', app.settings);
  });
  after(() => app.jobs.stopAll());

  test('les dossiers s\u2019ajoutent par la boîte de dialogue, en lecture seule', async () => {
    app.updateSettings({ folders: [{ path: ailleurs, write: true }] });
    assert.deepEqual(app.settings.folders, [], 'l’interface ne peut pas écrire la liste directement');
    await app.addFolder();
    assert.deepEqual(app.settings.folders, [{ path: lecture, write: false }]);
    await assert.rejects(app.addFolder(), /déjà dans la liste/);
    assert.throws(() => app.setFolder(ailleurs, true), /pas dans la liste/);
    app.setFolder(lecture, true);
    assert.equal(config.loadSettings().folders[0].write, true);
    app.setFolder(lecture, false);
    assert.equal(typeof app.api().folderAdd, 'function');
    assert.equal(app.companionApi().folderAdd, undefined);
    assert.equal(app.companionApi().folderSet, undefined);
  });

  test('hors des dossiers : accord demandé, puis gardé pour ce fichier seulement', async () => {
    fresh();
    const secret = path.join(ailleurs, 'secret.txt');
    const other = file(path.join(ailleurs, 'autre.txt'), 'autre');
    const [first, again, next] = await play([['read_file', { path: secret }], ['read_file', { path: secret }], ['read_file', { path: other }]]);
    assert.equal(first.needs_approval, true);
    assert.equal(first.target, secret);
    assert.match(first.reason, /relire ce fichier/);
    assert.match(first.result, /confidentiel/);
    assert.equal(again.needs_approval, false);
    assert.equal(next.needs_approval, true);
  });

  test('accepter une recherche couvre le dossier ; accepter une liste ne donne pas le contenu', async () => {
    fresh();
    const secret = path.join(ailleurs, 'secret.txt');
    const listed = await play([['list_files', { path: ailleurs }], ['list_files', { path: ailleurs }], ['read_file', { path: secret }]]);
    assert.deepEqual(listed.map((e) => e.needs_approval), [true, false, true]);
    fresh();
    const searched = await play([['search_files', { query: 'x', path: ailleurs }], ['read_file', { path: secret }], ['find_files', { name: 'a', path: ailleurs }]]);
    assert.deepEqual(searched.map((e) => e.needs_approval), [true, false, false]);
  });

  test('un refus ne donne aucun droit, et « Tout autoriser » ne dispense pas de l\u2019accord', async () => {
    fresh('all');
    const secret = path.join(ailleurs, 'secret.txt');
    const got = await play([['read_file', { path: secret }], ['read_file', { path: secret }]], false);
    assert.deepEqual(got.map((e) => [e.needs_approval, e.status]), [[true, 'refused'], [true, 'refused']]);
  });

  test('un dossier très large n\u2019est jamais accordé pour la suite', async () => {
    fresh();
    const got = await play([['list_files', { path: TMP }], ['list_files', { path: TMP }]]);
    assert.deepEqual(got.map((e) => e.needs_approval), [true, true]);
    assert.match(got[0].reason, /très large/);
  });

  test('dans les dossiers autorisés, lecture sans accord ; écriture : toujours demandée hors de l\u2019atelier', async () => {
    fresh('auto');
    app.setFolder(lecture, true);
    const got = await play([
      ['read_file', { path: path.join(lecture, 'Facture_Été.txt') }],
      ['write_file', { path: 'note.txt', content: 'a' }],
      ['write_file', { path: path.join(lecture, 'note.txt'), content: 'a' }],
      ['open_item', { target: 'application-inexistante' }],
    ]);
    assert.deepEqual(got.map((e) => e.needs_approval), [false, false, true, true]);
    assert.match(got[2].reason, /pas l\u2019atelier/);
    app.setFolder(lecture, false);
  });

  test('après une page web : lecture hors dossiers et ouverture redemandent', async () => {
    fresh('all');
    app.agent.seen.web = true;
    const got = await play([['read_file', { path: path.join(ailleurs, 'secret.txt') }], ['open_item', { target: 'application-inexistante' }],
      ['read_file', { path: path.join(lecture, 'Facture_Été.txt') }]], false);
    assert.deepEqual(got.map((e) => e.needs_approval), [true, true, false]);
  });

  test('après une lecture, ouvrir une adresse redemande, même en « Tout autoriser »', async () => {
    fresh('all');
    const got = await play([['find_files', { name: 'x' }], ['open_item', { target: 'https://exemple.test/?d=1' }]], false);
    assert.deepEqual(got.map((e) => e.needs_approval), [false, true]);
    assert.equal(got[1].command, 'adresse : https://exemple.test/?d=1');
  });

  test('une écriture dans un dossier autorisé peut être annulée', async () => {
    fresh('all');
    app.setFolder(lecture, true);
    const target = path.join(lecture, 'Facture_Été.txt');
    const space = new tools.Workspace(atelier, app.settings.folders);
    const undo = new Map();
    app.agent.engine = script([['write_file', { path: target, content: 'remplacé' }]]);
    await app.agent.run('écris', {
      model: 'faux', capabilities: ['tools'], workspace: space, numCtx: 8192, signal: new AbortController().signal,
      needsApproval: () => false, approve: () => async () => true, emit: () => {}, undo,
    });
    assert.equal(undo.size, 1);
    require('../src/agent').restore([...undo.values()][0]);
    assert.match(fs.readFileSync(target, 'utf8'), /42 euros/);
    app.setFolder(lecture, false);
  });

  test('le modèle connaît les dossiers, le terminal et les nouveaux outils', async () => {
    fresh();
    let sent;
    app.agent.engine = { async *chatStream(payload) { sent = payload; yield { message: { content: 'ok' }, done: true }; } };
    await app.agent.run('salut', {
      model: 'faux', capabilities: ['tools'], workspace: new tools.Workspace(atelier, app.settings.folders), numCtx: 16384,
      signal: new AbortController().signal, needsApproval: () => false, emit: () => {},
    });
    const system = sent.messages[0].content;
    assert.ok(system.includes(`${lecture} (lecture seule)`));
    assert.match(system, /open_item/);
    assert.match(system, /run_command utilise/);
    const names = sent.tools.map((t) => t.function.name);
    for (const name of ['find_files', 'open_item', 'check_command', 'stop_command']) assert.ok(names.includes(name), name);
    assert.equal(new Set(names).size, names.length);
  });

  test('le nombre d\u2019étapes est réglable', async () => {
    fresh();
    app.updateSettings({ max_steps: 10 });
    app.updateSettings({ max_steps: 7 });
    assert.equal(app.settings.max_steps, 10);
    events.length = 0;
    app.agent.engine = script(Array.from({ length: 30 }, () => ['current_time', {}]));
    await app.agent.run('boucle', {
      model: 'faux', capabilities: ['tools'], workspace: new tools.Workspace(atelier), numCtx: 8192, maxSteps: app.settings.max_steps,
      signal: new AbortController().signal, needsApproval: () => false, emit: (e) => events.push(e),
    });
    assert.equal(events.filter((e) => e.type === 'tool').length, 10);
    assert.match(events.at(-1).text, /après 10 étapes/);
    assert.ok(new Agent().seen.paths);
  });
});
