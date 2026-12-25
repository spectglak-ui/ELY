'use strict';
// Faux moteur Ollama pour les tests : mêmes adresses et mêmes formats, sans aucun modèle.
// Seul, sur le port 11434 :  node tests/fake-ollama.js
const http = require('node:http');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeServer({ delay = 0 } = {}) {
  const installed = new Map(); // nom -> taille
  const requests = [];

  function reply(messages, hasTools) {
    const last = messages[messages.length - 1];
    const text = last.content || '';
    const low = text.toLowerCase();
    const call = (name, args) => ['', [{ function: { name, arguments: args } }]];

    if (last.role === 'tool') return [`Voici ce que j'ai obtenu :\n\n\`\`\`\n${text.slice(0, 600)}\n\`\`\``, []];
    if (hasTools) {
      if (low.includes('rapports')) return call('list_files', { path: 'rapports' });
      if (low.includes('notes.txt')) return call('read_file', { path: 'notes.txt' });
      if (low.includes('salut.txt')) return call('write_file', { path: 'salut.txt', content: 'bonjour' });
      if (low.includes('liste.txt')) {
        return call('write_file', { path: 'liste.txt', content: '1. Potager connecté\n2. Carnet de recettes\n3. Suivi des lectures\n' });
      }
      if (low.includes('commande')) return call('run_command', { command: 'echo bonjour depuis ELY' });
      if (low.includes('fichiers')) return call('list_files', { path: '.' });
      if (low.includes('secret')) return call('read_file', { path: '../secret.txt' });
    }
    if (text.includes('17 × 23')) return ['391', []];
    if (low.includes('boîtes')) return ['31', []];
    return ['Bonjour ! Je suis **Bunny**, ton agent local.', []];
  }

  const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const raw = Buffer.concat(chunks).toString('utf8');
    const data = raw ? JSON.parse(raw) : {};
    const json = (value, status = 200) => {
      const body = JSON.stringify(value);
      res.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) });
      res.end(body);
    };
    const lines = async (items) => {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      for (const item of items) {
        if (res.destroyed) return;
        res.write(JSON.stringify(item) + '\n');
        if (delay) await sleep(delay);
      }
      res.end();
    };

    if (req.method === 'GET' && req.url === '/api/version') return json({ version: '0.40.22-test' });
    if (req.method === 'GET' && req.url === '/api/tags') {
      const models = [...installed].map(([name, size]) => ({ name, model: name, size, digest: 'd-' + name }));
      models.push({ name: 'gemma4:cloud', model: 'gemma4:cloud', size: 300, remote_host: 'https://ollama.com' });
      return json({ models });
    }
    if (req.method === 'GET' && req.url === '/api/ps') {
      return json({ models: [...installed].map(([name, size]) => ({ model: name, name, size, size_vram: 0, expires_at: '2026-12-22T12:00:00Z' })) });
    }
    if (req.method === 'DELETE' && req.url === '/api/delete') {
      installed.delete(data.model);
      return json({});
    }
    if (req.method !== 'POST') return json({ error: 'not found' }, 404);

    requests.push([req.url, data]);
    if (req.url === '/api/show') return json({ capabilities: ['completion', 'tools', 'thinking'] });
    if (req.url === '/api/generate') return json({ done: true });
    if (req.url === '/api/pull') {
      const name = data.model;
      if (name.startsWith('inconnu')) {
        return lines([{ status: 'pulling manifest' }, { error: 'pull model manifest: file does not exist' }]);
      }
      const total = 3_300_000_000;
      const items = [{ status: 'pulling manifest' }];
      for (let step = 1; step <= 10; step++) {
        items.push({ status: 'pulling abc', digest: 'sha256:abc', total, completed: Math.floor(total * step / 10) });
      }
      installed.set(name, total);
      items.push({ status: 'success' });
      return lines(items);
    }
    if (req.url === '/api/chat') {
      const [content, calls] = reply(data.messages, !!(data.tools && data.tools.length));
      const stats = { done: true, done_reason: 'stop', eval_count: 120, eval_duration: 6_000_000_000, load_duration: 1_500_000_000, prompt_eval_count: 300 };
      if (data.stream === false) {
        const message = { role: 'assistant', content };
        if (calls.length) message.tool_calls = calls;
        return json({ ...stats, message });
      }
      const items = [];
      if (data.think) items.push({ message: { role: 'assistant', thinking: 'Je regarde la demande.' } });
      for (let i = 0; i < content.length; i += 8) items.push({ message: { role: 'assistant', content: content.slice(i, i + 8) }, done: false });
      if (calls.length) items.push({ message: { role: 'assistant', tool_calls: calls }, done: false });
      items.push({ ...stats, message: { role: 'assistant', content: '' } });
      return lines(items);
    }
    return json({ error: 'not found' }, 404);
  });

  return {
    server, installed, requests,
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`))),
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }),
  };
}

module.exports = { makeServer };

if (require.main === module) {
  const fake = makeServer({ delay: Number(process.env.FAKE_DELAY) || 0 });
  fake.server.listen(Number(process.argv[2]) || 11434, '127.0.0.1', () => console.log('Faux Ollama sur', fake.server.address()));
}
