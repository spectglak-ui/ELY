'use strict';
// Choix des modèles adaptés à la machine.
const CATALOG = require('./catalog.json');

const round = (x, digits) => {
  const k = 10 ** digits;
  return Math.round(x * k) / k;
};

function loadCatalog() {
  return CATALOG;
}

/** Mémoire utilisable (Go) : sur la carte graphique, et pour le processeur. */
function budgets(hw) {
  const ram = hw.ram_gb;
  const system = Math.max(0, ram - Math.max(2.5, ram * 0.18));
  if (hw.unified) {
    const gpu = ram * (ram >= 8 ? 0.70 : 0.55);
    return [gpu, Math.max(gpu, system)];
  }
  const cards = (hw.gpus || []).filter((g) => g.usable);
  const gpu = cards.reduce((sum, g) => sum + Math.max(0, g.vram_gb - 0.8), 0);
  return [gpu, system];
}

/** Place du modèle sur cette machine : mode, vitesse estimée, pénalité de lenteur. */
function assess(model, hw, bench) {
  const size = hw.unified ? model.size_mac_gb : model.size_gb;
  const need = round(size * 1.1 + 0.8, 1); // poids + contexte d'environ 8 000 tokens
  const [gpu, cpu] = budgets(hw);
  const total = hw.unified ? cpu : gpu + cpu;
  let tokens = null;
  let mode;
  let factor;

  if (gpu > 0 && need <= gpu) {
    mode = 'gpu';
    factor = 1.0;
  } else if (need > total) {
    mode = 'trop_grand';
    factor = 0.0;
  } else if (gpu > 0 && !hw.unified) {
    mode = 'mixte';
    factor = 0.25 + 0.5 * (gpu / need);
  } else {
    mode = 'cpu';
    const bandwidth = (bench && bench.memory_gbps) || 10.0;
    tokens = Math.min(60.0, (2 * bandwidth) / (size * Math.max(model.active, 0.25)));
    if (tokens >= 12) factor = 0.95;
    else if (tokens >= 7) factor = 0.85;
    else if (tokens >= 4) factor = 0.65;
    else if (tokens >= 2) factor = 0.4;
    else factor = 0.2;
    tokens = round(tokens, 1);
  }

  const diskOk = hw.disk_free_gb >= size + 1;
  return { size, need_gb: need, mode, factor, est_tokens: tokens, disk_ok: diskOk };
}

function score(model, info, usage) {
  if (info.mode === 'trop_grand') return 0.0;
  if (usage === 'code') return model.code * info.factor;
  if (usage === 'rapide') {
    const weight = info.size * Math.max(model.active, 0.25);
    return (model.general * info.factor ** 2) / (1 + weight / 6);
  }
  return model.general * info.factor;
}

/** Liste de tous les modèles évalués, et jusqu'à trois choix conseillés. */
function recommend(hw, bench, usage = 'general') {
  const rows = loadCatalog().models.map((model) => {
    const info = assess(model, hw, bench);
    return { ...model, ...info, score: round(score(model, info, usage), 2) };
  });

  const usable = rows.filter((r) => r.score > 0 && r.disk_ok);
  const ranked = [...usable].sort((a, b) => b.score - a.score || a.size - b.size);
  const picks = [];
  if (ranked.length) picks.push({ tag: ranked[0].tag, label: 'Meilleur choix' });
  if (ranked.length > 1) picks.push({ tag: ranked[1].tag, label: 'Autre bon choix' });
  const taken = new Set(picks.map((p) => p.tag));
  if (picks.length) {
    const smallest = Math.min(...usable.filter((r) => taken.has(r.tag)).map((r) => r.size));
    const lighter = usable.filter((r) => r.size < smallest);
    const rest = ranked.filter((r) => !taken.has(r.tag));
    if (lighter.length) {
      let best = lighter[0];
      for (const r of lighter) if (score(r, r, 'rapide') > score(best, best, 'rapide')) best = r;
      picks.push({ tag: best.tag, label: 'Plus léger' });
    } else if (rest.length) {
      picks.push({ tag: rest[0].tag, label: 'Aussi possible' });
    }
  }

  rows.sort((a, b) => (a.mode === 'trop_grand') - (b.mode === 'trop_grand') || b.score - a.score || a.size - b.size);
  return { models: rows, picks };
}

function machineSummary(hw) {
  const [gpu, cpu] = budgets(hw);
  const best = Math.max(gpu, cpu);
  if (best < 5) return 'Machine modeste : seuls les très petits modèles seront agréables.';
  if (best < 12) return 'Machine correcte : les petits modèles (jusqu\u2019à 9B) conviennent.';
  if (best < 22) return 'Bonne machine : les modèles moyens (9B à 20B) conviennent.';
  if (best < 42) return 'Machine puissante : les grands modèles (27B à 35B) conviennent.';
  return 'Station de travail : presque tous les modèles locaux conviennent.';
}

module.exports = { loadCatalog, budgets, assess, score, recommend, machineSummary };
