'use strict';
// Tests des modèles locaux (.gguf / .basalt), des modules d'amélioration (capacités & LoRA) et de Piper intégré.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { describe, test } = require('node:test');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'ely-mod-'));
process.env.HOME = path.join(TMP, 'home');
process.env.USERPROFILE = process.env.HOME;
process.env.ELY_DATA_DIR = path.join(process.env.HOME, '.ely');
fs.mkdirSync(process.env.HOME, { recursive: true });

const companion = require('../src/companion');
const extensions = require('../src/extensions');
const localModels = require('../src/local-models');
const modules = require('../src/modules');
const voice = require('../src/voice');

/** Construit un mini fichier GGUF v3 valide avec quelques métadonnées chaîne. */
function makeGgufBuffer(entries) {
  const parts = [];
  const head = Buffer.alloc(24);
  head.write('GGUF', 0, 'ascii');
  head.writeUInt32LE(3, 4); // version
  head.writeBigUInt64LE(1n, 8); // tensor_count
  head.writeBigUInt64LE(BigInt(entries.length), 16); // kv_count
  parts.push(head);
  const pushStr = (str) => {
    const b = Buffer.from(str, 'utf8');
    const len = Buffer.alloc(8);
    len.writeBigUInt64LE(BigInt(b.length), 0);
    parts.push(len, b);
  };
  for (const [k, v] of entries) {
    pushStr(k);
    const t = Buffer.alloc(4);
    t.writeUInt32LE(8, 0); // GGUF_TYPE_STRING
    parts.push(t);
    pushStr(v);
  }
  return Buffer.concat(parts);
}

describe('Voix Piper intégrées', () => {
  test('les 3 voix françaises sont présentes et résolues par défaut', () => {
    for (const id of ['siwis', 'tom', 'upmc']) {
      const p = companion.builtinVoicePath(id);
      assert.ok(p, `Voix ${id} manquante dans resources/voices`);
      assert.ok(fs.existsSync(p), `Fichier introuvable : ${p}`);
      assert.ok(fs.existsSync(`${p}.json`), `Config JSON manquante pour ${id}`);
    }
    const next = companion.update({ ...companion.DEFAULTS }, { piper_preset: 'tom' });
    assert.equal(path.basename(companion.resolvePiperVoice(next)), 'fr_FR-tom-medium.onnx');
  });

  test('la synthèse Piper intégrée produit bien un fichier WAV', async () => {
    const settings = { ...companion.DEFAULTS, voice_engine: 'piper', piper_preset: 'siwis' };
    const prog = companion.detectPiperProgram(settings);
    if (!prog.found) return; // environnement sans piper.exe
    const wav = await voice.synthesize('Bonjour, ceci est un essai.', settings);
    assert.equal(wav.subarray(0, 4).toString('ascii'), 'RIFF');
    assert.equal(wav.subarray(8, 12).toString('ascii'), 'WAVE');
  });
});

describe('Modèles locaux (.gguf et .basalt)', () => {
  test('inspecte un fichier .gguf et un fichier .basalt', () => {
    const ggufPath = path.join(TMP, 'qwen3-custom.gguf');
    fs.writeFileSync(ggufPath, makeGgufBuffer([
      ['general.architecture', 'qwen2'],
      ['general.name', 'Qwen3-Custom-4B'],
    ]));
    const infoG = localModels.inspectModelFile(ggufPath);
    assert.equal(infoG.format, 'gguf');
    assert.equal(infoG.library, 'GGUF');
    assert.equal(infoG.architecture, 'qwen2');
    assert.equal(infoG.family, 'Qwen');
    assert.equal(infoG.valid_header, true);
    assert.equal(infoG.is_adapter, false);

    const basaltPath = path.join(TMP, 'gemma4-12b.basalt');
    fs.writeFileSync(basaltPath, 'BASALT');
    const infoB = localModels.inspectModelFile(basaltPath);
    assert.equal(infoB.format, 'basalt');
    assert.equal(infoB.library, 'Basalt');
    assert.equal(infoB.family, 'Gemma');

    localModels.addEntry({ filePath: ggufPath, name: 'mon-qwen', ollamaTag: 'mon-qwen' });
    localModels.addEntry({ filePath: basaltPath, name: 'gemma4-12b' });
    assert.equal(localModels.withAvailability().length, 2);
  });

  test('détecte un adaptateur LoRA GGUF dans l\u2019en-tête', () => {
    const loraPath = path.join(TMP, 'qwen-tools-lora.gguf');
    fs.writeFileSync(loraPath, makeGgufBuffer([
      ['general.architecture', 'qwen2'],
      ['general.type', 'adapter'],
      ['general.name', 'Qwen-Tools-LoRA'],
    ]));
    const info = localModels.inspectModelFile(loraPath);
    assert.equal(info.is_adapter, true);
    assert.equal(info.library, 'GGUF LoRA');
  });
});

describe('Modules d\u2019amélioration (Capacités & LoRA)', () => {
  test('distingue capacités et LoRA, et calcule la compatibilité selon le modèle', () => {
    const hw = { ram_gb: 16, unified: false, gpus: [{ usable: true, vram_gb: 8 }] };
    const qwenNoVision = { name: 'qwen3.5:4b', family: 'Qwen', format: 'ollama', size_gb: 3.3, tools: true, vision: false };
    const gemmaVision = { name: 'gemma4:12b', family: 'Gemma', format: 'ollama', size_gb: 8.0, tools: true, vision: true };

    const viewQwen = modules.view({ targetModel: qwenNoVision, hardware: hw });
    const ocrQwen = viewQwen.capabilities.find((c) => c.id === 'cap-ocr-paddle');
    assert.equal(ocrQwen.compat.fit, 'recommended'); // car sans vision

    const loraQwen = viewQwen.loras.find((l) => l.id === 'lora-qwen-tools');
    assert.equal(loraQwen.compat.fit, 'compatible');
    const loraLlama = viewQwen.loras.find((l) => l.id === 'lora-llama-code');
    assert.equal(loraLlama.compat.fit, 'incompatible');

    const viewGemma = modules.view({ targetModel: gemmaVision, hardware: hw });
    assert.equal(viewGemma.loras.find((l) => l.id === 'lora-gemma-companion').compat.fit, 'compatible');
    assert.equal(viewGemma.loras.find((l) => l.id === 'lora-qwen-tools').compat.fit, 'incompatible');
  });

  test('activer le module Node.js enregistre un outil valide dans extensions', () => {
    modules.setEnabled('cap-node-lite', true);
    const loaded = extensions.load();
    assert.ok(loaded.tools.has('recherche_semantique'));
    assert.equal(loaded.errors.length, 0);
    modules.setEnabled('cap-node-lite', false);
    assert.equal(extensions.load().tools.has('recherche_semantique'), false);
  });

  test('ajoute et inspecte un dossier LoRA PEFT local', () => {
    const peftDir = path.join(TMP, 'mon-lora-peft');
    fs.mkdirSync(peftDir, { recursive: true });
    fs.writeFileSync(path.join(peftDir, 'adapter_config.json'), JSON.stringify({
      peft_type: 'LORA',
      r: 16,
      base_model_name_or_path: 'Qwen/Qwen3-4B',
    }));
    const entry = modules.addLocalLora(peftDir, 'Mon-LoRA-Qwen');
    assert.equal(entry.format, 'peft');
    assert.equal(entry.family, 'Qwen');
    assert.equal(entry.library, 'PEFT');
  });

  test('viewAsync retourne rapidement sans bloquer', async () => {
    const hw = { ram_gb: 16, unified: false, gpus: [] };
    const v = await modules.viewAsync({ targetModel: { name: 'qwen3.5:4b' }, hardware: hw });
    assert.ok(Array.isArray(v.capabilities));
    assert.ok(Array.isArray(v.loras));
  });
});
