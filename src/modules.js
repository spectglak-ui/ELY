'use strict';
// Modules d'amélioration ELY :
// 1) Capacités pour l'agent Bunny (outils & compétences propulsés par des librairies locales Node ou Python) ;
// 2) Adaptateurs LoRA (PEFT / GGUF LoRA) associés à une famille de modèle précise.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

const config = require('./config');
const extensions = require('./extensions');
const localModels = require('./local-models');
const pythonEnv = require('./python-env');
const { worker } = require('./python-worker');
const CATALOG = require('./modules-catalog.json');

const STATE_FILE = 'modules.json';

function loadCatalog() {
  return CATALOG.modules || [];
}

function loadState() {
  const raw = config.load(STATE_FILE, {});
  return {
    enabled: Array.isArray(raw.enabled) ? raw.enabled.filter((x) => typeof x === 'string') : [],
    custom_loras: Array.isArray(raw.custom_loras) ? raw.custom_loras : [],
  };
}

function saveState(state) {
  config.save(STATE_FILE, state);
  return state;
}

/** Déduit la famille et le format d'un modèle cible (Ollama, GGUF local ou Basalt). */
function describeTargetModel(model) {
  if (!model) return { name: '', family: 'Autre', format: 'ollama', tools: true, vision: false, size_gb: 0 };
  const name = model.name || model.tag || '';
  const family = model.family || localModels.inferFamily(name);
  const format = model.format || (model.library === 'Basalt' ? 'basalt' : 'ollama');
  return {
    name,
    family,
    format,
    tools: model.tools !== false,
    vision: !!model.vision,
    size_gb: Number(model.size_gb || 0),
  };
}

function gpuVramGb(hw) {
  if (!hw) return 0;
  if (hw.unified) return Math.round(hw.ram_gb * 0.7);
  return (hw.gpus || []).filter((g) => g.usable).reduce((s, g) => s + Number(g.vram_gb || 0), 0);
}

/** Évalue la compatibilité d'un module avec le modèle sélectionné et la machine. */
function assessModule(mod, targetModel, hw, pyStatus, installedPkgs) {
  const model = describeTargetModel(targetModel);
  const ram = hw ? Number(hw.ram_gb || 0) : 16;
  const vram = gpuVramGb(hw);

  if (mod.kind === 'lora') {
    const formats = mod.supported_formats || ['ollama', 'gguf'];
    const families = mod.target_families || [];
    const formatOk = formats.includes(model.format) || (model.format === 'ollama' && formats.includes('gguf'));
    if (!formatOk) {
      return {
        fit: 'incompatible',
        label: 'Format incompatible',
        reason: `Conçu pour ${formats.join(' / ')} — le modèle sélectionné est au format ${model.format}.`,
      };
    }
    if (families.length && !families.includes('Autre') && !families.includes(model.family)) {
      return {
        fit: 'incompatible',
        label: 'Famille différente',
        reason: `Adaptateur prévu pour ${families.join(' / ')} (modèle actif : ${model.family}).`,
      };
    }
    if (mod.min_ram_gb && ram && ram < mod.min_ram_gb) {
      return {
        fit: 'warn',
        label: 'Mémoire juste',
        reason: `Recommande ${mod.min_ram_gb} Go de RAM (${Math.round(ram)} Go détectés).`,
      };
    }
    return {
      fit: 'compatible',
      label: `Compatible · ${model.family}`,
      reason: `S\u2019adapte directement à la famille ${model.family} (${mod.library}).`,
    };
  }

  // Capacité pour Bunny
  const isInstalled = mod.runtime === 'node'
    ? true
    : (mod.pip_packages || []).every((p) => installedPkgs.has(p.toLowerCase()));

  if (mod.runtime === 'python' && !isInstalled && !pyStatus.system_found) {
    return {
      fit: 'warn',
      label: 'Python 3 requis',
      reason: `Nécessite Python 3 sur la machine pour installer ${mod.library}.`,
    };
  }
  if (mod.min_vram_gb && vram < mod.min_vram_gb) {
    if (ram >= (mod.min_ram_gb || 16)) {
      return {
        fit: 'warn',
        label: 'Lent sans GPU',
        reason: `${mod.min_vram_gb} Go de VRAM GPU conseillés pour ${mod.library} (tournera sur CPU/RAM).`,
      };
    }
    return {
      fit: 'incompatible',
      label: 'Mémoire insuffisante',
      reason: `Demande au moins ${mod.min_vram_gb} Go de VRAM ou ${mod.min_ram_gb} Go de RAM.`,
    };
  }
  if (mod.min_ram_gb && ram && ram < mod.min_ram_gb) {
    return {
      fit: 'warn',
      label: 'RAM limitée',
      reason: `${mod.min_ram_gb} Go de RAM conseillés (${Math.round(ram)} Go détectés).`,
    };
  }

  const prefers = mod.prefer_for || [];
  if (prefers.includes('no_vision') && !model.vision && model.name) {
    return {
      fit: 'recommended',
      label: 'Recommandé (sans vision)',
      reason: `${model.name} ne lit pas les images : ce module comble ce manque.`,
    };
  }
  if (prefers.includes('small_model') && model.size_gb > 0 && model.size_gb <= 10) {
    return {
      fit: 'recommended',
      label: 'Recommandé (modèle compact)',
      reason: `Aide ${model.name} (${model.size_gb} Go) à travailler sur de gros dossiers sans saturer son contexte.`,
    };
  }
  if (prefers.includes('no_python') && mod.runtime === 'node') {
    return {
      fit: 'recommended',
      label: 'Prêt · Sans dépendance',
      reason: 'Fonctionne immédiatement avec le moteur Node.js intégré à ELY.',
    };
  }
  if (prefers.includes('gpu') && vram >= (mod.min_vram_gb || 6)) {
    return {
      fit: 'recommended',
      label: 'Adapté à ton GPU',
      reason: `Ton GPU (${Math.round(vram)} Go VRAM) permet d\u2019exécuter ${mod.library} localement.`,
    };
  }
  return {
    fit: 'compatible',
    label: 'Compatible',
    reason: `Utilisable avec ${model.name || 'tous les modèles'} via ${mod.library}.`,
  };
}

// ------------------------------------------------------------------ Scripts d'outils générés pour Bunny
function moduleToolSpec(id) {
  switch (id) {
    case 'cap-node-lite':
      return {
        name: 'recherche_semantique',
        json: {
          nom: 'recherche_semantique',
          description: 'Recherche les passages les plus pertinents par score TF-IDF dans les fichiers texte du dossier de travail.',
          parametres: {
            requete: { type: 'texte', description: 'Mots-clés ou question à rechercher', obligatoire: true },
            cible: { type: 'chemin', description: 'Sous-dossier facultatif (par défaut : tout l\u2019atelier)', obligatoire: false },
          },
          commande: ['{node}', '{dossier}/mod_cap-node-lite.js', '{requete}', '{cible}'],
          delai_s: 30,
          accord: false,
        },
        scriptName: 'mod_cap-node-lite.js',
        scriptBody: `'use strict';
const fs = require('node:fs');
const path = require('node:path');
const query = String(process.argv[2] || '').toLowerCase();
const root = path.resolve(process.argv[3] || process.cwd());
const terms = query.split(/[^\\p{L}\\p{N}_-]+/u).filter((t) => t.length >= 2);
if (!terms.length) { console.log('Requête trop courte.'); process.exit(0); }
const skip = new Set(['node_modules', '.git', '__pycache__', '.venv']);
const hits = [];
const walk = (dir) => {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (hits.length > 200) return;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (!skip.has(e.name)) walk(p); }
    else if (e.isFile() && /\\.(md|txt|json|js|ts|py|csv|html|css|yml|yaml)$/i.test(e.name)) {
      try {
        const txt = fs.readFileSync(p, 'utf8');
        if (txt.length > 500000) continue;
        const low = txt.toLowerCase();
        let score = 0;
        for (const t of terms) {
          let idx = 0, c = 0;
          while ((idx = low.indexOf(t, idx)) >= 0) { c++; idx += t.length; }
          if (c) score += 1 + Math.log(1 + c);
        }
        if (score > 0) {
          const first = terms.map((t) => low.indexOf(t)).filter((i) => i >= 0).sort((a, b) => a - b)[0] || 0;
          const excerpt = txt.slice(Math.max(0, first - 80), first + 220).replace(/\\s+/g, ' ').trim();
          hits.push({ file: path.relative(root, p), score, excerpt });
        }
      } catch {}
    }
  }
};
walk(root);
hits.sort((a, b) => b.score - a.score);
if (!hits.length) console.log('Aucun passage pertinent trouvé.');
else console.log(hits.slice(0, 8).map((h) => '- ' + h.file + ' (' + h.score.toFixed(1) + ') : ' + h.excerpt).join('\\n'));
`,
      };

    case 'cap-rag-st':
      return {
        name: 'memoire_rag',
        json: {
          nom: 'memoire_rag',
          description: 'Recherche sémantique (sentence-transformers) dans les fichiers texte et Markdown du dossier de travail.',
          parametres: {
            question: { type: 'texte', description: 'Question ou sujet recherché', obligatoire: true },
            cible: { type: 'chemin', description: 'Dossier à interroger', obligatoire: false },
          },
          commande: [pythonEnv.venvPython(), '{dossier}/mod_cap-rag-st.py', '{question}', '{cible}'],
          delai_s: 120,
          accord: false,
        },
        scriptName: 'mod_cap-rag-st.py',
        scriptBody: `import sys, os
from pathlib import Path
from sentence_transformers import SentenceTransformer, util

question = sys.argv[1]
root = Path(sys.argv[2] if len(sys.argv) > 2 and sys.argv[2] else os.getcwd())
chunks, sources = [], []
for p in root.rglob('*'):
    if p.is_file() and p.suffix.lower() in {'.txt', '.md', '.py', '.js', '.json', '.csv'} and p.stat().st_size < 300_000:
        try:
            text = p.read_text(encoding='utf-8', errors='ignore')
        except Exception:
            continue
        for i in range(0, len(text), 600):
            part = text[i:i+700].strip()
            if len(part) > 30:
                chunks.append(part)
                sources.append(str(p.relative_to(root)))
    if len(chunks) >= 250:
        break
if not chunks:
    print('Aucun document indexable trouvé.')
    sys.exit(0)
model = SentenceTransformer('all-MiniLM-L6-v2')
q_emb = model.encode(question, convert_to_tensor=True)
c_emb = model.encode(chunks, convert_to_tensor=True)
scores = util.cos_sim(q_emb, c_emb)[0]
top = scores.topk(min(5, len(chunks)))
for score, idx in zip(top.values, top.indices):
    print(f"- {sources[int(idx)]} (score {float(score):.2f}) : {chunks[int(idx)][:280].replace(chr(10), ' ')}")
`,
      };

    case 'cap-ocr-paddle':
      return {
        name: 'lire_image_ocr',
        json: {
          nom: 'lire_image_ocr',
          description: 'Extrait le texte contenu dans une image (.png, .jpg, .webp) grâce à PaddleOCR.',
          parametres: {
            image: { type: 'chemin', description: 'Chemin de l\u2019image dans le dossier de travail', obligatoire: true },
          },
          commande: [pythonEnv.venvPython(), '{dossier}/mod_cap-ocr-paddle.py', '{image}'],
          delai_s: 120,
          accord: false,
        },
        scriptName: 'mod_cap-ocr-paddle.py',
        scriptBody: `import sys, logging
logging.disable(logging.WARNING)
from paddleocr import PaddleOCR

ocr = PaddleOCR(use_angle_cls=True, lang='fr', show_log=False)
res = ocr.ocr(sys.argv[1], cls=True)
lines = []
for block in (res or []):
    for item in (block or []):
        if item and len(item) >= 2 and item[1]:
            lines.append(item[1][0])
print('\\n'.join(lines) if lines else 'Aucun texte détecté dans l image.')
`,
      };

    case 'cap-nlp-spacy':
      return {
        name: 'analyser_texte_nlp',
        json: {
          nom: 'analyser_texte_nlp',
          description: 'Analyse grammaticale et statistiques d\u2019un fichier texte avec spaCy.',
          parametres: {
            fichier: { type: 'chemin', description: 'Fichier texte à analyser', obligatoire: true },
          },
          commande: [pythonEnv.venvPython(), '{dossier}/mod_cap-nlp-spacy.py', '{fichier}'],
          delai_s: 60,
          accord: false,
        },
        scriptName: 'mod_cap-nlp-spacy.py',
        scriptBody: `import sys
from pathlib import Path
from collections import Counter
import spacy

text = Path(sys.argv[1]).read_text(encoding='utf-8', errors='ignore')[:100000]
try:
    nlp = spacy.load('fr_core_news_sm')
except Exception:
    nlp = spacy.blank('fr')
doc = nlp(text)
ents = Counter((e.text.strip(), e.label_) for e in doc.ents if e.text.strip())
words = Counter(t.lemma_.lower() for t in doc if t.is_alpha and not t.is_stop)
print(f"Caractères : {len(text)} | Tokens : {len(doc)}")
if ents:
    print("Entités :", ', '.join(f"{t} [{l}] ({c})" for (t, l), c in ents.most_common(12)))
print("Mots fréquents :", ', '.join(f"{w} ({c})" for w, c in words.most_common(15)))
`,
      };

    case 'cap-vision-clip':
      return {
        name: 'chercher_image_clip',
        json: {
          nom: 'chercher_image_clip',
          description: 'Classe des descriptions candidates sur une image locale via OpenCLIP.',
          parametres: {
            image: { type: 'chemin', description: 'Image à analyser', obligatoire: true },
            descriptions: { type: 'texte', description: 'Liste de descriptions séparées par des virgules', obligatoire: true },
          },
          commande: [pythonEnv.venvPython(), '{dossier}/mod_cap-vision-clip.py', '{image}', '{descriptions}'],
          delai_s: 120,
          accord: false,
        },
        scriptName: 'mod_cap-vision-clip.py',
        scriptBody: `import sys, torch, open_clip
from PIL import Image

img_path, labels_raw = sys.argv[1], sys.argv[2]
labels = [x.strip() for x in labels_raw.split(',') if x.strip()]
model, _, preprocess = open_clip.create_model_and_transforms('ViT-B-32', pretrained='laion2b_s34b_b79k')
tokenizer = open_clip.get_tokenizer('ViT-B-32')
image = preprocess(Image.open(img_path)).unsqueeze(0)
text = tokenizer(labels)
with torch.no_grad():
    img_f = model.encode_image(image)
    txt_f = model.encode_text(text)
    img_f /= img_f.norm(dim=-1, keepdim=True)
    txt_f /= txt_f.norm(dim=-1, keepdim=True)
    probs = (100.0 * img_f @ txt_f.T).softmax(dim=-1)[0]
for label, p in sorted(zip(labels, probs.tolist()), key=lambda x: -x[1]):
    print(f"- {label} : {p*100:.1f} %")
`,
      };

    case 'cap-topics-bertopic':
      return {
        name: 'regrouper_themes',
        json: {
          nom: 'regrouper_themes',
          description: 'Regroupe les lignes ou paragraphes d\u2019un fichier texte par thèmes avec BERTopic.',
          parametres: {
            fichier: { type: 'chemin', description: 'Fichier contenant des notes ou lignes à regrouper', obligatoire: true },
          },
          commande: [pythonEnv.venvPython(), '{dossier}/mod_cap-topics-bertopic.py', '{fichier}'],
          delai_s: 180,
          accord: false,
        },
        scriptName: 'mod_cap-topics-bertopic.py',
        scriptBody: `import sys
from pathlib import Path
from bertopic import BERTopic

docs = [l.strip() for l in Path(sys.argv[1]).read_text(encoding='utf-8', errors='ignore').splitlines() if len(l.strip()) > 20]
if len(docs) < 5:
    print("Il faut au moins 5 paragraphes/lignes pour extraire des thèmes.")
    sys.exit(0)
topic_model = BERTopic(language="multilingual", verbose=False)
topic_model.fit_transform(docs[:300])
print(topic_model.get_topic_info().head(8).to_string(index=False))
`,
      };

    case 'cap-diffusers':
      return {
        name: 'generer_image',
        json: {
          nom: 'generer_image',
          description: 'Génère une image en local avec Hugging Face Diffusers (enregistrée dans le dossier de travail).',
          parametres: {
            invite: { type: 'texte', description: 'Description de l\u2019image à générer (en anglais conseillé)', obligatoire: true },
            sortie: { type: 'chemin', description: 'Chemin du fichier .png de sortie', obligatoire: true },
          },
          commande: [pythonEnv.venvPython(), '{dossier}/mod_cap-diffusers.py', '{invite}', '{sortie}'],
          delai_s: 300,
          accord: true,
        },
        scriptName: 'mod_cap-diffusers.py',
        scriptBody: `import sys, torch
from diffusers import AutoPipelineForText2Image

prompt, out_path = sys.argv[1], sys.argv[2]
device = "cuda" if torch.cuda.is_available() else "cpu"
dtype = torch.float16 if device == "cuda" else torch.float32
pipe = AutoPipelineForText2Image.from_pretrained("stabilityai/sd-turbo", torch_dtype=dtype)
pipe.to(device)
image = pipe(prompt=prompt, num_inference_steps=2, guidance_scale=0.0).images[0]
image.save(out_path)
print("Image générée :", out_path)
`,
      };

    case 'cap-audio-speechbrain':
      return {
        name: 'analyser_audio',
        json: {
          nom: 'analyser_audio',
          description: 'Analyse un fichier audio WAV local (durée, niveau, taux d\u2019échantillonnage) avec SpeechBrain/Torchaudio.',
          parametres: {
            audio: { type: 'chemin', description: 'Fichier audio (.wav)', obligatoire: true },
          },
          commande: [pythonEnv.venvPython(), '{dossier}/mod_cap-audio-speechbrain.py', '{audio}'],
          delai_s: 60,
          accord: false,
        },
        scriptName: 'mod_cap-audio-speechbrain.py',
        scriptBody: `import sys, wave
with wave.open(sys.argv[1], 'rb') as w:
    frames = w.getnframes()
    rate = w.getframerate()
    ch = w.getnchannels()
    print(f"Canaux : {ch} | Fréquence : {rate} Hz | Durée : {frames/max(rate,1):.2f} s")
`,
      };

    default:
      return null;
  }
}

function syncExtensionTool(id, active) {
  const folders = extensions.ensureFolders();
  const spec = moduleToolSpec(id);
  if (!spec) return;
  const jsonFile = path.join(folders.tools, `mod_${id}.json`);
  const scriptFile = path.join(folders.tools, spec.scriptName);
  if (active) {
    fs.writeFileSync(scriptFile, spec.scriptBody, 'utf8');
    fs.writeFileSync(jsonFile, JSON.stringify(spec.json, null, 2), 'utf8');
  } else {
    try { fs.rmSync(jsonFile, { force: true }); } catch { /* absent */ }
    try { fs.rmSync(scriptFile, { force: true }); } catch { /* absent */ }
  }
}

// ------------------------------------------------------------------ Adaptateurs LoRA locaux (GGUF / PEFT)
function inspectLora(targetPath) {
  const resolved = path.resolve(String(targetPath || ''));
  let stat;
  try {
    stat = fs.statSync(resolved);
  } catch {
    throw new Error(`Chemin introuvable : ${resolved}`);
  }
  if (stat.isDirectory()) {
    const cfgFile = path.join(resolved, 'adapter_config.json');
    if (!fs.existsSync(cfgFile)) throw new Error('Ce dossier ne contient pas de fichier adapter_config.json (PEFT).');
    const cfg = JSON.parse(fs.readFileSync(cfgFile, 'utf8'));
    const base = String(cfg.base_model_name_or_path || '');
    const family = localModels.inferFamily(`${base} ${path.basename(resolved)}`);
    const weights = ['adapter_model.safetensors', 'adapter_model.bin'].find((f) => fs.existsSync(path.join(resolved, f))) || '';
    const sizeBytes = weights ? fs.statSync(path.join(resolved, weights)).size : 0;
    return {
      id: '',
      name: path.basename(resolved),
      path: resolved,
      format: 'peft',
      library: 'PEFT',
      family,
      base_model: base,
      peft_type: cfg.peft_type || 'LORA',
      rank: cfg.r || null,
      size_gb: Math.round((sizeBytes / 1e9) * 100) / 100,
      summary: `Adaptateur ${cfg.peft_type || 'LORA'} (rang ${cfg.r || '?'}) pour ${base || family}.`,
    };
  }
  if (path.extname(resolved).toLowerCase() !== '.gguf') {
    throw new Error('Sélectionne un fichier LoRA .gguf ou un dossier PEFT (adapter_config.json).');
  }
  const header = localModels.parseGgufHeader(resolved);
  const name = header.name || path.basename(resolved, '.gguf');
  const family = localModels.inferFamily(`${header.architecture} ${name}`);
  return {
    id: '',
    name,
    path: resolved,
    format: 'gguf',
    library: 'GGUF LoRA',
    family,
    base_model: header.architecture || '',
    peft_type: 'LORA',
    rank: null,
    size_gb: Math.round((stat.size / 1e9) * 100) / 100,
    summary: `Adaptateur LoRA au format GGUF (${family}) applicable dans Ollama ou llama.cpp.`,
  };
}

function addLocalLora(targetPath, customName) {
  const info = inspectLora(targetPath);
  const state = loadState();
  const cleanName = String(customName || info.name).trim().slice(0, 100) || info.name;
  const existing = state.custom_loras.find((l) => l.path.toLowerCase() === info.path.toLowerCase());
  const entry = {
    ...info,
    id: existing ? existing.id : `local-lora-${crypto.randomUUID().slice(0, 8)}`,
    name: cleanName,
    added_at: existing ? existing.added_at : new Date().toISOString(),
  };
  state.custom_loras = existing
    ? state.custom_loras.map((l) => (l.id === existing.id ? entry : l))
    : [...state.custom_loras, entry];
  saveState(state);
  return entry;
}

function removeLocalLora(id) {
  const state = loadState();
  state.custom_loras = state.custom_loras.filter((l) => l.id !== id);
  saveState(state);
  return state;
}

/** Construit la vue complète à partir d'un état Python donné. */
function buildView({ targetModel = null, hardware = null, jobs = {}, pyStatus, installedPkgs }) {
  const state = loadState();

  const capabilities = [];
  const loras = [];

  for (const mod of loadCatalog()) {
    const compat = assessModule(mod, targetModel, hardware, pyStatus, installedPkgs);
    const job = jobs[mod.id] || null;
    let installed = false;
    if (mod.kind === 'capability') {
      installed = mod.runtime === 'node'
        ? true
        : (mod.pip_packages || []).every((p) => installedPkgs.has(p.toLowerCase()));
    }
    const enabled = state.enabled.includes(mod.id);
    const item = {
      ...mod,
      installed,
      enabled,
      compat,
      job,
      custom: false,
    };
    if (mod.kind === 'lora') loras.push(item);
    else capabilities.push(item);
  }

  for (const lora of state.custom_loras) {
    const compat = assessModule({
      kind: 'lora',
      library: lora.library,
      target_families: [lora.family],
      supported_formats: lora.format === 'peft' ? ['peft', 'ollama', 'gguf'] : ['ollama', 'gguf'],
    }, targetModel, hardware, pyStatus, installedPkgs);
    loras.push({
      id: lora.id,
      kind: 'lora',
      name: lora.name,
      library: lora.library,
      libraries: [lora.library, lora.peft_type || 'LORA'],
      target_families: [lora.family],
      supported_formats: [lora.format],
      path: lora.path,
      exists: fs.existsSync(lora.path),
      size_gb: lora.size_gb,
      summary: lora.summary,
      details: `Fichier local : ${lora.path}`,
      installed: true,
      enabled: false,
      compat,
      job: null,
      custom: true,
    });
  }

  return {
    python: pyStatus,
    target: describeTargetModel(targetModel),
    capabilities,
    loras,
  };
}

/** Vue synchrone (utilisée par les tests). */
function view({ targetModel = null, hardware = null, jobs = {} } = {}) {
  return buildView({
    targetModel,
    hardware,
    jobs,
    pyStatus: pythonEnv.status(),
    installedPkgs: pythonEnv.listInstalledSync(),
  });
}

/** Vue asynchrone et non bloquante pour l'interface. */
async function viewAsync({ targetModel = null, hardware = null, jobs = {}, force = false } = {}) {
  const [pyStatus, installedPkgs] = await Promise.all([
    pythonEnv.statusAsync(force),
    pythonEnv.listInstalled(force),
  ]);
  return buildView({ targetModel, hardware, jobs, pyStatus, installedPkgs });
}

function setEnabled(id, enabled) {
  const mod = loadCatalog().find((m) => m.id === id && m.kind === 'capability');
  if (!mod) throw new Error('Module introuvable.');
  const state = loadState();
  const next = new Set(state.enabled);
  if (enabled) next.add(id);
  else next.delete(id);
  state.enabled = [...next];
  saveState(state);
  syncExtensionTool(id, !!enabled);
  return state;
}

/** Exécute une capacité Python via le worker persistant (modèles gardés chauds en RAM/VRAM). */
const WORKER_TASKS = {
  memoire_rag: (args, ws) => worker.call('rag', { question: args.question, root: args.cible ? ws.resolve(args.cible) : ws.root }),
  lire_image_ocr: (args, ws) => worker.call('ocr', { image: ws.resolve(args.image) }),
  chercher_image_clip: (args, ws) => worker.call('clip', { image: ws.resolve(args.image), descriptions: args.descriptions }),
  generer_image: (args, ws) => worker.call('diffusers', { prompt: args.invite, out_path: ws.resolve(args.sortie) }, { timeout: 300000 }),
  analyser_audio: (args, ws) => worker.call('audio', { audio: ws.resolve(args.audio) }),
};

function hasWorkerTask(name) {
  return Object.prototype.hasOwnProperty.call(WORKER_TASKS, name);
}

async function runWorkerTask(name, args, ws) {
  const fn = WORKER_TASKS[name];
  if (!fn) throw new Error(`Tâche worker inconnue : ${name}`);
  const res = await fn(args || {}, ws);
  let imageBase64 = '';
  if (res.image_path && fs.existsSync(res.image_path)) {
    try {
      const buf = fs.readFileSync(res.image_path);
      if (buf.length <= 2_500_000) imageBase64 = buf.toString('base64');
    } catch { /* ignoré */ }
  }
  return {
    ok: true,
    text: res.text || 'Terminé.',
    image: imageBase64 || undefined,
    path: res.image_path || undefined,
  };
}

module.exports = {
  loadCatalog,
  loadState,
  saveState,
  describeTargetModel,
  assessModule,
  inspectLora,
  addLocalLora,
  removeLocalLora,
  syncExtensionTool,
  setEnabled,
  hasWorkerTask,
  runWorkerTask,
  view,
  viewAsync,
};
