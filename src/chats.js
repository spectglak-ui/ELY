'use strict';
// Historique multi-conversations sauvegardé dans ~/.ely/chats/<id>.json.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const config = require('./config');

const MAX_CHATS = 60;
const ID_RE = /^[a-zA-Z0-9_-]{6,64}$/;

function chatsDir() {
  const dir = path.join(config.dataDir(), 'chats');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  return dir;
}

function fileOf(id) {
  if (!ID_RE.test(String(id || ''))) throw new Error('Identifiant de conversation non valide.');
  return path.join(chatsDir(), `${id}.json`);
}

function newId() {
  return `chat_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
}

function titleFrom(log = [], messages = []) {
  const firstUser = log.find((item) => item.kind === 'user' && item.text)
    || messages.find((m) => m.role === 'user' && m.content);
  if (!firstUser) return 'Nouvelle conversation';
  const raw = String(firstUser.text || firstUser.content || '').replace(/\s+/g, ' ').trim();
  return raw.slice(0, 64) + (raw.length > 64 ? '…' : '');
}

/** Supprime les données base64 lourdes dans l'historique persisté pour garder des fichiers légers. */
function compactMessages(messages = []) {
  return messages.map((m) => {
    if (!m || typeof m !== 'object') return m;
    if (!Array.isArray(m.images) || !m.images.length) return m;
    const copy = { ...m };
    delete copy.images;
    return copy;
  });
}

function compactLog(log = []) {
  return log.slice(-200).map((item) => {
    if (!item || typeof item !== 'object') return item;
    if (item.image && String(item.image).length > 180000) {
      const copy = { ...item };
      delete copy.image;
      return copy;
    }
    return item;
  });
}

function saveChat({ id, title, model = '', messages = [], log = [], seen = null }) {
  const chatId = ID_RE.test(String(id || '')) ? id : newId();
  if (!messages.length && !log.length) return null;
  const existing = loadChat(chatId);
  const now = new Date().toISOString();
  const payload = {
    id: chatId,
    title: String(title || (existing && existing.title) || titleFrom(log, messages)).trim().slice(0, 90) || 'Conversation',
    model,
    created_at: (existing && existing.created_at) || now,
    updated_at: now,
    messages: compactMessages(messages),
    log: compactLog(log),
    seen: seen ? { web: !!seen.web, local: !!seen.local, sites: [...(seen.sites || [])] } : null,
  };
  const target = fileOf(chatId);
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, target);
  pruneOld();
  return payload;
}

function loadChat(id) {
  try {
    return JSON.parse(fs.readFileSync(fileOf(id), 'utf8'));
  } catch {
    return null;
  }
}

function renameChat(id, title) {
  const chat = loadChat(id);
  if (!chat) throw new Error('Conversation introuvable.');
  const clean = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 90);
  if (!clean) throw new Error('Titre vide.');
  chat.title = clean;
  chat.updated_at = new Date().toISOString();
  const target = fileOf(id);
  const tmp = `${target}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(chat), { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, target);
  return chat;
}

function deleteChat(id) {
  try {
    fs.rmSync(fileOf(id), { force: true });
  } catch { /* absent */ }
}

function listChats() {
  const dir = chatsDir();
  const rows = [];
  for (const name of fs.readdirSync(dir)) {
    if (!name.endsWith('.json')) continue;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(dir, name), 'utf8'));
      rows.push({
        id: data.id,
        title: data.title || 'Conversation',
        model: data.model || '',
        updated_at: data.updated_at || '',
        count: (data.log || []).filter((i) => i.kind === 'user' || i.kind === 'agent').length,
      });
    } catch { /* fichier abîmé */ }
  }
  rows.sort((a, b) => String(b.updated_at).localeCompare(String(a.updated_at)));
  return rows;
}

function pruneOld() {
  const all = listChats();
  for (const old of all.slice(MAX_CHATS)) deleteChat(old.id);
}

module.exports = {
  newId,
  titleFrom,
  saveChat,
  loadChat,
  renameChat,
  deleteChat,
  listChats,
  deleteChat,
};
