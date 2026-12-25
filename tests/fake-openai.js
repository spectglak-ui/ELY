'use strict';
// Faux serveur compatible OpenAI pour les tests : mêmes adresses et mêmes formats, sans aucun modèle.
// Seul, sur le port 8080 :  node tests/fake-openai.js
// Les options simulent des serveurs différents (sans outils, sans images, sans flux…).
const http = require('node:http');

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function makeServer(options = {}) {
  const o = {
    delay: 0, key: '', models: true, tools: true, vision: true, streaming: true, streamOptions: true,
    usage: true, efforts: ['off', 'low', 'high'], thinkTags: false, ...options,
  };
  const requests = [];

  const textOf = (content) => (Array.isArray(content) ? content.filter((p) => p.type === 'text').map((p) => p.text).join(' ') : content || '');
  const hasImage = (messages) => messages.some((m) => Array.isArray(m.content) && m.content.some((p) => p.type === 'image_url'));

  /** [texte, appels d'outils]. */
  function reply(messages, hasTools) {
    const last = messages[messages.length - 1];
    const text = textOf(last.content);
    const low = text.toLowerCase();
    const call = (name, args) => ['', [{ name, args }]];

    if (last.role === 'tool') return [`Voici ce que j'ai obtenu :\n\n\`\`\`\n${text.slice(0, 600)}\n\`\`\``, []];
    if (hasImage(messages)) return ['Rouge', []];
    if (hasTools) {
      if (low.includes('current_time') || low.includes('quelle heure')) return call('current_time', {});
      if (low.includes('rapports')) return call('list_files', { path: 'rapports' });
      if (low.includes('notes.txt')) return call('read_file', { path: 'notes.txt' });
      if (low.includes('salut.txt')) return call('write_file', { path: 'salut.txt', content: 'bonjour' });
      if (low.includes('commande')) return call('run_command', { command: 'echo bonjour depuis ELY' });
      if (low.includes('fichiers')) return call('list_files', { path: '.' });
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
    const fail = (status, message) => json({ error: { message, type: 'invalid_request_error' } }, status);

    if (o.key && req.headers.authorization !== `Bearer ${o.key}`) return fail(401, 'Invalid API key');
    if (req.method === 'GET' && req.url === '/health') return json({ status: 'ok', loaded: true });
    if (req.method === 'GET' && req.url === '/v1/models') {
      if (!o.models) return fail(404, 'not found');
      return json({ object: 'list', data: [{ id: 'qwen4-fake', object: 'model' }] });
    }
    if (req.method !== 'POST' || req.url !== '/v1/chat/completions') return fail(404, 'not found');

    requests.push(data);
    const messages = data.messages || [];
    if (data.stream_options && !o.streamOptions) return fail(400, 'Unknown field: stream_options');
    if (data.tools && !o.tools) return fail(400, 'tools are not supported by this server');
    if (hasImage(messages) && !o.vision) return fail(400, 'image input is not supported');
    if (data.reasoning_effort && !o.efforts.includes(data.reasoning_effort)) return fail(400, `invalid reasoning_effort: ${data.reasoning_effort}`);

    let [content, calls] = reply(messages, !!(data.tools && data.tools.length));
    if (o.thinkTags && !calls.length) content = `<think>Je réfléchis un instant.</think>\n\n${content}`;
    const thinking = data.reasoning_effort === 'high' && !calls.length ? 'Je regarde la demande.' : '';
    const usage = { prompt_tokens: 300, completion_tokens: 120, total_tokens: 420 };

    if (!data.stream || !o.streaming) {
      const message = { role: 'assistant', content };
      if (thinking) message.reasoning_content = thinking;
      if (calls.length) message.tool_calls = calls.map((c, i) => ({ id: `call_${i}`, type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }));
      return json({ id: 'x', object: 'chat.completion', choices: [{ index: 0, message, finish_reason: calls.length ? 'tool_calls' : 'stop' }], ...(o.usage ? { usage } : {}) });
    }

    res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache' });
    const send = async (choice, extra = {}) => {
      if (res.destroyed) return;
      res.write(`data: ${JSON.stringify({ id: 'x', object: 'chat.completion.chunk', choices: choice ? [choice] : [], ...extra })}\n\n`);
      if (o.delay) await sleep(o.delay);
    };
    await send({ index: 0, delta: { role: 'assistant', content: '' } });
    if (thinking) await send({ index: 0, delta: { reasoning_content: thinking } });
    for (let i = 0; i < content.length; i += 8) await send({ index: 0, delta: { content: content.slice(i, i + 8) } });
    calls.forEach(async (c, i) => { c.index = i; });
    for (const [i, c] of calls.entries()) {
      const args = JSON.stringify(c.args);
      await send({ index: 0, delta: { tool_calls: [{ index: i, id: `call_${i}`, type: 'function', function: { name: c.name, arguments: '' } }] } });
      const cut = Math.ceil(args.length / 2);
      for (const part of [args.slice(0, cut), args.slice(cut)]) {
        if (part) await send({ index: 0, delta: { tool_calls: [{ index: i, function: { arguments: part } }] } });
      }
    }
    await send({ index: 0, delta: {}, finish_reason: calls.length ? 'tool_calls' : 'stop' });
    if (data.stream_options && data.stream_options.include_usage && o.usage) await send(null, { usage });
    res.write('data: [DONE]\n\n');
    res.end();
  });

  return {
    server, requests, options: o,
    listen: () => new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(`http://127.0.0.1:${server.address().port}`))),
    close: () => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }),
  };
}

module.exports = { makeServer };

if (require.main === module) {
  const fake = makeServer({ delay: Number(process.env.FAKE_DELAY) || 0, key: process.env.FAKE_KEY || '' });
  fake.server.listen(Number(process.argv[2]) || 8080, '127.0.0.1', () => console.log('Faux serveur OpenAI sur', fake.server.address()));
}
