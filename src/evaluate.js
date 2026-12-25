'use strict';
// Test d'un modèle installé, sur cette machine : vitesse, usage des outils, exactitude.
// Les réponses aux outils sont simulées : aucun fichier n'est touché.
const { thinkValue } = require('./agent');
const tools = require('./tools');
const { stamp } = require('./bench');

const SYSTEM = 'Tu es un agent avec des outils sur les fichiers d\u2019un dossier de travail. '
  + 'Utilise un outil quand la demande le nécessite, sinon réponds directement.';

function callsOf(message) {
  return (message.tool_calls || []).map((call) => {
    const fn = call.function || {};
    return [fn.name, fn.arguments && typeof fn.arguments === 'object' ? fn.arguments : {}];
  });
}

const pathOf = (args) => String(args.path || '').replace(/\\/g, '/').trim().replace(/^[./]+/, '').replace(/\/+$/, '').toLowerCase();
const used = (name, check) => (message) => callsOf(message).some(([n, a]) => n === name && check(a));
const answers = (expected) => (message) => {
  const text = (message.content || '').replace(/[\u202f\u00a0 ]/g, '');
  return text.includes(expected) && !(message.tool_calls && message.tool_calls.length);
};
const user = (text) => [{ role: 'user', content: text }];

const TOOL_TESTS = [
  ['Lister un dossier', user('Quels fichiers y a-t-il dans le dossier rapports ?'),
    used('list_files', (a) => pathOf(a).endsWith('rapports'))],
  ['Lire un fichier', user('Lis le fichier notes.txt et résume-le.'),
    used('read_file', (a) => pathOf(a).endsWith('notes.txt'))],
  ['Créer un fichier', user('Crée le fichier salut.txt contenant le mot bonjour.'),
    used('write_file', (a) => pathOf(a).endsWith('salut.txt') && String(a.content || '').toLowerCase().includes('bonjour'))],
  ['Ne pas utiliser d\u2019outil inutilement', user('Dis-moi simplement bonjour.'),
    (m) => !!(m.content || '').trim() && !(m.tool_calls && m.tool_calls.length)],
  ['Exploiter le résultat d\u2019un outil', [
    { role: 'user', content: 'Quel code est écrit dans code.txt ?' },
    { role: 'assistant', content: '', tool_calls: [{ function: { name: 'read_file', arguments: { path: 'code.txt' } } }] },
    { role: 'tool', tool_name: 'read_file', content: 'Le code est 7391.' }],
  answers('7391')],
];

const LOGIC_TESTS = [
  ['Calcul', user('Combien font 17 × 23 ? Réponds uniquement avec le nombre.'), answers('391')],
  ['Petit problème', user('J\u2019ai 3 boîtes de 12 œufs et j\u2019en casse 5. Combien d\u2019œufs intacts reste-t-il ? Réponds uniquement avec le nombre.'),
    answers('31')],
];

/** Note sur 100 : outils 60, exactitude 15, vitesse 25 (maximum à 25 tokens/s). */
function agentScore(toolPassed, toolTotal, logicPassed, logicTotal, speed) {
  return Math.round(60 * toolPassed / toolTotal + 15 * logicPassed / logicTotal + 25 * Math.min((speed || 0) / 25, 1));
}

async function evaluate(engine, model, capabilities, { numCtx = 8192, progress = () => {}, signal } = {}) {
  const ask = (messages, withTools, limit) => {
    const payload = {
      model,
      messages: [{ role: 'system', content: SYSTEM }, ...messages],
      options: { num_ctx: numCtx, temperature: 0, seed: 1, num_predict: limit },
      keep_alive: '5m',
    };
    if (withTools) payload.tools = tools.DEFINITIONS;
    const think = thinkValue(model, capabilities, false);
    if (think !== undefined) payload.think = think;
    return engine.chat(payload, signal);
  };

  progress('Chargement du modèle et mesure de la vitesse');
  const start = Date.now();
  const reply = await ask(user('Explique en cinq phrases ce qu\u2019est une adresse IP.'), false, 220);
  const duration = reply.eval_duration || 0;
  const speed = duration ? (reply.eval_count || 0) / (duration / 1e9) : 0;
  const load = (reply.load_duration || 0) / 1e9;

  let gpuShare = null;
  for (const item of await engine.running()) {
    if ((item.model || item.name) === model && item.size) gpuShare = Math.round(100 * (item.size_vram || 0) / item.size);
  }

  const details = [];
  const hasTools = capabilities.includes('tools');
  for (const [group, list] of [['outils', TOOL_TESTS], ['logique', LOGIC_TESTS]]) {
    for (const [label, messages, check] of list) {
      if (signal && signal.aborted) throw new Error('Test annulé.');
      progress(`Épreuve : ${label}`);
      const passed = group === 'outils' && !hasTools ? false : !!check((await ask(messages, group === 'outils', 600)).message || {});
      details.push({ name: label, group, passed });
    }
  }

  const toolPassed = details.filter((d) => d.group === 'outils' && d.passed).length;
  const logicPassed = details.filter((d) => d.group === 'logique' && d.passed).length;
  return {
    tokens_per_second: Math.round(speed * 10) / 10,
    load_seconds: Math.round(load * 10) / 10,
    gpu_percent: gpuShare,
    tool_passed: toolPassed, tool_total: TOOL_TESTS.length,
    logic_passed: logicPassed, logic_total: LOGIC_TESTS.length,
    score: agentScore(toolPassed, TOOL_TESTS.length, logicPassed, LOGIC_TESTS.length, speed),
    details,
    total_seconds: Math.round((Date.now() - start) / 1000),
    date: stamp(),
  };
}

module.exports = { evaluate, agentScore, TOOL_TESTS, LOGIC_TESTS };
