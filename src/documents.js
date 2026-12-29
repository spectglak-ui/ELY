'use strict';
// Lecture des documents (PDF, Word, Excel) et des textes dans les encodages courants.
// Un document est lu dans un fil à part : un fichier énorme ou abîmé ne fige pas ELY.
const fs = require('node:fs');
const path = require('node:path');
const zlib = require('node:zlib');
const { pathToFileURL } = require('node:url');
const { Worker, isMainThread, parentPort, workerData } = require('node:worker_threads');

const MAX_DOCUMENT = 30_000_000; // taille du fichier
const MAX_ENTRY = 60_000_000;    // une partie décompressée d'un document Office (bombe zip)
const MAX_UNPACKED = 150_000_000;
const MAX_CHARS = 2_000_000;     // texte extrait
const TIMEOUT = 30000;
const CACHE_SIZE = 3;
const KINDS = { '.pdf': 'pdf', '.docx': 'docx', '.docm': 'docx', '.xlsx': 'xlsx', '.xlsm': 'xlsx' };

class DocumentError extends Error {}

const kindOf = (file) => KINDS[path.extname(file).toLowerCase()] || null;

// ---------------------------------------------------------------- textes

/** Décode un fichier texte : UTF-8, UTF-16 ou Windows-1252. null si ce n'est pas du texte. */
function decodeText(data) {
  const as = (encoding) => new TextDecoder(encoding).decode(data);
  if (data[0] === 0xff && data[1] === 0xfe) return as('utf-16le');
  if (data[0] === 0xfe && data[1] === 0xff) return as('utf-16be');
  const head = data.subarray(0, 4096);
  if (head.includes(0)) {
    // UTF-16 sans marque : un octet nul sur deux, presque toujours du même côté.
    let even = 0;
    let odd = 0;
    for (let i = 0; i < head.length; i++) {
      if (head[i] === 0) {
        if (i % 2) odd += 1;
        else even += 1;
      }
    }
    const half = head.length / 2;
    if (odd > half * 0.6 && even < half * 0.05) return as('utf-16le');
    if (even > half * 0.6 && odd < half * 0.05) return as('utf-16be');
    return null;
  }
  const utf8 = as('utf-8');
  if (!utf8.includes('\ufffd')) return utf8;
  // Quelques octets abîmés dans un texte UTF-8, ou un ancien fichier Windows ?
  let broken = 0;
  let accented = 0;
  for (let i = 0; i < utf8.length; i++) {
    const code = utf8.charCodeAt(i);
    if (code === 0xfffd) broken += 1;
    else if (code > 127) accented += 1;
  }
  return accented > broken * 3 ? utf8 : as('windows-1252');
}

// ---------------------------------------------------------------- Office : zip et XML

/** Lecteur minimal d'archive zip : renvoie une fonction qui donne le texte d'une partie, ou null. */
function unzip(data) {
  const damaged = () => new DocumentError('Document illisible : abîmé, protégé par mot de passe ou d\u2019un ancien format.');
  let end = -1;
  for (let i = data.length - 22; i >= Math.max(0, data.length - 65557); i--) {
    if (data.readUInt32LE(i) === 0x06054b50) {
      end = i;
      break;
    }
  }
  if (end < 0) throw damaged();
  const count = data.readUInt16LE(end + 10);
  let offset = data.readUInt32LE(end + 16);
  const entries = new Map();
  for (let n = 0; n < count && offset + 46 <= data.length; n++) {
    if (data.readUInt32LE(offset) !== 0x02014b50) break;
    const nameLength = data.readUInt16LE(offset + 28);
    entries.set(data.toString('utf8', offset + 46, offset + 46 + nameLength), {
      method: data.readUInt16LE(offset + 10), size: data.readUInt32LE(offset + 20), local: data.readUInt32LE(offset + 42),
    });
    offset += 46 + nameLength + data.readUInt16LE(offset + 30) + data.readUInt16LE(offset + 32);
  }
  let unpacked = 0;
  return (name) => {
    const entry = entries.get(name);
    if (!entry) return null;
    if (entry.local + 30 > data.length) throw damaged();
    const start = entry.local + 30 + data.readUInt16LE(entry.local + 26) + data.readUInt16LE(entry.local + 28);
    const raw = data.subarray(start, start + entry.size);
    let bytes = raw;
    if (entry.method === 8) {
      try {
        bytes = zlib.inflateRawSync(raw, { maxOutputLength: MAX_ENTRY });
      } catch {
        throw new DocumentError('Document illisible ou trop volumineux une fois décompressé.');
      }
    } else if (entry.method !== 0) throw damaged();
    unpacked += bytes.length;
    if (unpacked > MAX_UNPACKED) throw new DocumentError('Document trop volumineux une fois décompressé.');
    return bytes.toString('utf8');
  };
}

const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
const entities = (text) => (text.includes('&') ? text.replace(/&(#x[0-9a-fA-F]{1,6}|#\d{1,7}|amp|lt|gt|quot|apos);/g, (whole, code) => {
  if (code[0] !== '#') return NAMED[code];
  const value = code[1] === 'x' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10);
  return value <= 0x10ffff ? String.fromCodePoint(value) : whole;
}) : text);

/** Parcourt un XML balise par balise, en une seule passe (pas d'expression qui revient en arrière). */
function* tokens(xml) {
  let i = 0;
  while (i < xml.length) {
    const open = xml.indexOf('<', i);
    if (open < 0) return;
    if (open > i) yield { text: xml.slice(i, open) };
    const close = xml.indexOf('>', open + 1);
    if (close < 0) return;
    const tag = xml.slice(open + 1, close);
    const closing = tag[0] === '/';
    let from = closing ? 1 : 0;
    let to = from;
    while (to < tag.length && !' \t\r\n/'.includes(tag[to])) to += 1;
    let name = tag.slice(from, to);
    const colon = name.indexOf(':');
    const prefix = colon >= 0 ? name.slice(0, colon) : '';
    // Certains logiciels préfixent les balises d'Excel (x:row) : le préfixe « x » est ignoré.
    if (prefix === 'x') name = name.slice(colon + 1);
    yield { name, tag, closing, empty: tag.endsWith('/') };
    i = close + 1;
  }
}

function attribute(tag, name) {
  const found = new RegExp(`\\s${name}="([^"]*)"`).exec(tag);
  return found ? entities(found[1]) : null;
}

// ---------------------------------------------------------------- Word

function docxText(read) {
  const xml = read('word/document.xml');
  if (xml === null) throw new DocumentError('Ce fichier n\u2019est pas un document Word.');
  const out = [];
  let length = 0;
  let inText = false;
  let inRun = false;
  let tables = 0;
  const push = (part) => {
    out.push(part);
    length += part.length;
  };
  for (const token of tokens(xml)) {
    if (length > MAX_CHARS) break;
    if (token.text !== undefined) {
      if (inText) push(entities(token.text));
      continue;
    }
    const { name, closing, empty } = token;
    if (name === 'w:t') inText = !closing && !empty;
    else if (name === 'w:r') inRun = !closing && !empty;
    else if (name === 'w:tab' && inRun) push('\t');
    else if ((name === 'w:br' || name === 'w:cr') && !closing) push('\n');
    else if (name === 'w:tbl') tables += closing ? -1 : 1;
    else if (name === 'w:p' && (closing || empty)) push(tables > 0 ? ' ' : '\n');
    else if (name === 'w:tc' && closing) push('| ');
    else if (name === 'w:tr' && closing) push('\n');
  }
  return out.join('').trim();
}

// ---------------------------------------------------------------- Excel

/** Numéros des formats de date intégrés d'Excel. */
const DATE_FORMATS = new Set([14, 15, 16, 17, 18, 19, 20, 21, 22, 27, 28, 29, 30, 31, 32, 33, 34, 35, 36, 45, 46, 47, 50, 51, 52, 53, 54, 55, 56, 57, 58]);

/** Pour chaque style de cellule : affiche-t-il une date ou une heure ? */
function dateStyles(xml) {
  const custom = new Set();
  const styles = [];
  let inCells = false;
  for (const token of tokens(xml || '')) {
    if (token.text !== undefined) continue;
    if (token.name === 'numFmt') {
      const code = (attribute(token.tag, 'formatCode') || '').replace(/"[^"]*"|\[[^\]]*\]|\\./g, '');
      if (/[ymdhs]/i.test(code)) custom.add(Number(attribute(token.tag, 'numFmtId')));
    } else if (token.name === 'cellXfs') inCells = !token.closing && !token.empty;
    else if (token.name === 'xf' && inCells && !token.closing) {
      const id = Number(attribute(token.tag, 'numFmtId'));
      styles.push(DATE_FORMATS.has(id) || custom.has(id));
    }
  }
  return styles;
}

/** Numéro de série d'Excel vers « 2026-12-28 », « 2026-12-28 14:30 » ou « 14:30 ». */
function excelDate(serial, from1904) {
  if (!(serial >= 0 && serial < 2958466)) return String(serial);
  const epoch = from1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
  const iso = new Date(epoch + Math.round(serial * 86400) * 1000).toISOString();
  const time = iso.slice(11, 16);
  if (serial < 1) return time;
  return time === '00:00' ? iso.slice(0, 10) : `${iso.slice(0, 10)} ${time}`;
}

/** « C12 » → 2 (colonnes comptées à partir de zéro). */
function columnOf(reference) {
  let column = 0;
  for (const letter of reference) {
    const value = letter.charCodeAt(0) - 64;
    if (value < 1 || value > 26) break;
    column = column * 26 + value;
  }
  return column - 1;
}

function sharedStrings(xml) {
  const strings = [];
  let current = null;
  let inText = false;
  let phonetic = false;
  for (const token of tokens(xml || '')) {
    if (token.text !== undefined) {
      if (inText && !phonetic && current !== null) current += entities(token.text);
      continue;
    }
    const { name, closing, empty } = token;
    if (name === 'si') {
      if (empty) strings.push('');
      else if (closing) {
        strings.push(current || '');
        current = null;
      } else current = '';
    } else if (name === 't') inText = !closing && !empty;
    else if (name === 'rPh') phonetic = !closing && !empty;
  }
  return strings;
}

function sheetText(xml, shared, styles, from1904, budget) {
  const lines = [];
  let row = 0;
  let cells = [];
  let cell = null;
  let field = null;
  const finishCell = () => {
    if (!cell) return;
    let value = cell.value;
    if (cell.type === 's') value = shared[Number(value)] || '';
    else if (cell.type === 'b') value = value === '1' ? 'VRAI' : 'FAUX';
    else if ((cell.type === 'n' || !cell.type) && value !== '') {
      const number = Number(value);
      if (styles[cell.style]) value = excelDate(number, from1904);
      else if (Number.isFinite(number)) value = String(Number(number.toPrecision(15)));
    }
    // Formule jamais calculée (fichier produit par un programme) : on montre la formule.
    if (value === '' && cell.formula) value = `=${cell.formula}`;
    if (value !== '' && cell.column < 200) cells[cell.column] = value.replace(/[\t\r\n]+/g, ' ');
    cell = null;
  };
  for (const token of tokens(xml)) {
    if (budget.left <= 0) break;
    if (token.text !== undefined) {
      if (cell && field) cell[field] += entities(token.text);
      continue;
    }
    const { name, closing, empty, tag } = token;
    if (name === 'row') {
      if (!closing) {
        row = Number(attribute(tag, 'r')) || row + 1;
        cells = [];
      }
      if (closing && cells.length) {
        const line = `${row}: ${Array.from(cells, (v) => v || '').join('\t')}`;
        lines.push(line);
        budget.left -= line.length;
      }
    } else if (name === 'c') {
      if (closing) finishCell();
      else {
        const column = attribute(tag, 'r') ? columnOf(attribute(tag, 'r')) : (cell ? cell.column + 1 : cells.length);
        cell = { column, type: attribute(tag, 't') || '', style: Number(attribute(tag, 's')) || 0, value: '', formula: '' };
        if (empty) finishCell();
      }
    } else if (name === 'v' || name === 't') field = !closing && !empty ? 'value' : null;
    else if (name === 'f') field = !closing && !empty ? 'formula' : null;
  }
  return lines;
}

function xlsxText(read) {
  const workbook = read('xl/workbook.xml');
  if (workbook === null) throw new DocumentError('Ce fichier n\u2019est pas un classeur Excel.');
  const targets = new Map();
  for (const token of tokens(read('xl/_rels/workbook.xml.rels') || '')) {
    if (token.text === undefined && token.name === 'Relationship') targets.set(attribute(token.tag, 'Id'), attribute(token.tag, 'Target') || '');
  }
  const sheets = [];
  let from1904 = false;
  for (const token of tokens(workbook)) {
    if (token.text !== undefined) continue;
    if (token.name === 'workbookPr') from1904 = /^(1|true)$/.test(attribute(token.tag, 'date1904') || '');
    else if (token.name === 'sheet' && !token.closing) sheets.push({ name: attribute(token.tag, 'name') || '', id: attribute(token.tag, 'r:id') });
  }
  const shared = sharedStrings(read('xl/sharedStrings.xml'));
  const styles = dateStyles(read('xl/styles.xml'));
  const budget = { left: MAX_CHARS };
  const out = [];
  sheets.forEach((sheet, index) => {
    if (budget.left <= 0) return;
    const target = targets.get(sheet.id) || `worksheets/sheet${index + 1}.xml`;
    const xml = read(target.startsWith('/') ? target.slice(1) : path.posix.join('xl', target));
    if (xml === null) return;
    const lines = sheetText(xml, shared, styles, from1904, budget);
    out.push(`=== Feuille « ${sheet.name} »`, ...(lines.length ? lines : ['(vide)']));
  });
  return out.join('\n');
}

// ---------------------------------------------------------------- PDF

async function pdfText(data) {
  const base = path.dirname(require.resolve('pdfjs-dist/package.json'));
  const pdfjs = await import(pathToFileURL(path.join(base, 'legacy', 'build', 'pdf.mjs')).href);
  const task = pdfjs.getDocument({
    data: new Uint8Array(data.buffer, data.byteOffset, data.byteLength).slice(),
    isEvalSupported: false, disableFontFace: true, useSystemFonts: false, verbosity: 0,
    cMapUrl: `${base}/cmaps/`, cMapPacked: true, standardFontDataUrl: `${base}/standard_fonts/`, wasmUrl: `${base}/wasm/`,
  });
  try {
    const document = await task.promise;
    const out = [];
    let length = 0;
    for (let number = 1; number <= document.numPages && length < MAX_CHARS; number++) {
      const page = await document.getPage(number);
      const content = await page.getTextContent();
      const text = content.items.map((item) => (item.str || '') + (item.hasEOL ? '\n' : '')).join('').trim();
      length += text.length;
      out.push(`--- Page ${number} sur ${document.numPages} ---\n${text}`);
      page.cleanup();
    }
    return out.join('\n');
  } finally {
    await task.destroy();
  }
}

/** Extraction elle-même (dans le fil de lecture). */
async function textOfDocument(file, kind) {
  const data = fs.readFileSync(file);
  if (kind === 'pdf') {
    let text;
    try {
      text = await pdfText(data);
    } catch (err) {
      if (err && err.name === 'PasswordException') throw new DocumentError('Ce PDF est protégé par un mot de passe.');
      if (err && err.code === 'MODULE_NOT_FOUND') throw new DocumentError('La bibliothèque pdf.js n\u2019est pas installée : lance « npm install » dans le dossier d\u2019ELY.');
      throw new DocumentError(`PDF illisible : ${(err && err.message) || err}`);
    }
    if (!text.replace(/--- Page \d+ sur \d+ ---/g, '').trim()) {
      return '(aucun texte dans ce PDF : il est sans doute numérisé, et ELY ne fait pas de reconnaissance de caractères)';
    }
    return text;
  }
  const read = unzip(data);
  return (kind === 'docx' ? docxText(read) : xlsxText(read)) || '(document vide)';
}

// ---------------------------------------------------------------- appel depuis ELY

const cache = new Map();

/** Texte d'un document. La suite d'un long document est servie sans le relire. */
function extract(file, { timeout = TIMEOUT, cancelled = () => false } = {}) {
  const kind = kindOf(file);
  const stat = fs.statSync(file);
  if (stat.size > MAX_DOCUMENT) return Promise.reject(new DocumentError('Document trop volumineux (plus de 30 Mo).'));
  const key = `${file}|${stat.mtimeMs}|${stat.size}`;
  if (cache.has(key)) return Promise.resolve(cache.get(key));
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: { elyDocument: { file, kind } }, resourceLimits: { maxOldGenerationSizeMb: 512 } });
    let done = false;
    let poll = null;
    let timer = null;
    const finish = (error, text) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      clearInterval(poll);
      worker.terminate();
      if (error) {
        reject(new DocumentError(error));
        return;
      }
      cache.set(key, text);
      while (cache.size > CACHE_SIZE) cache.delete(cache.keys().next().value);
      resolve(text);
    };
    timer = setTimeout(() => finish(`Document trop long à lire (plus de ${Math.round(timeout / 1000)} s).`), timeout);
    poll = setInterval(() => { if (cancelled()) finish('Lecture arrêtée.'); }, 100);
    worker.on('message', (message) => finish(message.error, message.text));
    worker.on('error', (err) => finish(`Document illisible : ${err.message}`));
    worker.on('exit', () => finish('Document illisible.'));
  });
}

if (!isMainThread && workerData && workerData.elyDocument) {
  const { file, kind } = workerData.elyDocument;
  textOfDocument(file, kind).then(
    (text) => parentPort.postMessage({ text }),
    (err) => parentPort.postMessage({ error: err instanceof DocumentError ? err.message : `Document illisible : ${err.message}` }),
  );
}

module.exports = { DocumentError, MAX_DOCUMENT, kindOf, decodeText, extract, textOfDocument, unzip, excelDate };
