'use strict';
// Worker Python persistant d'ELY (~/.ely/venv) : garde en mémoire les modèles lourds
// (sentence-transformers, PaddleOCR, OpenCLIP, Diffusers) entre plusieurs appels d'outils.
const { spawn } = require('node:child_process');
const path = require('node:path');
const readline = require('node:readline');

const pythonEnv = require('./python-env');

const WORKER_SCRIPT = `
import json, sys, traceback, wave
from pathlib import Path

MODELS = {}

def handle_rag(args):
    from sentence_transformers import SentenceTransformer, util
    question = args.get("question", "")
    root = Path(args.get("root") or ".")
    chunks, sources = [], []
    for p in root.rglob("*"):
        if p.is_file() and p.suffix.lower() in {".txt", ".md", ".py", ".js", ".json", ".csv"} and p.stat().st_size < 300_000:
            try:
                text = p.read_text(encoding="utf-8", errors="ignore")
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
        return {"text": "Aucun document indexable trouvé."}
    model = MODELS.get("st")
    if model is None:
        model = SentenceTransformer("all-MiniLM-L6-v2")
        MODELS["st"] = model
    q_emb = model.encode(question, convert_to_tensor=True)
    c_emb = model.encode(chunks, convert_to_tensor=True)
    scores = util.cos_sim(q_emb, c_emb)[0]
    top = scores.topk(min(5, len(chunks)))
    lines = [f"- {sources[int(idx)]} (score {float(score):.2f}) : {chunks[int(idx)][:280].replace(chr(10), ' ')}" for score, idx in zip(top.values, top.indices)]
    return {"text": "\\n".join(lines)}

def handle_ocr(args):
    import logging
    logging.disable(logging.WARNING)
    from paddleocr import PaddleOCR
    ocr = MODELS.get("ocr")
    if ocr is None:
        ocr = PaddleOCR(use_angle_cls=True, lang="fr", show_log=False)
        MODELS["ocr"] = ocr
    res = ocr.ocr(args.get("image", ""), cls=True)
    lines = []
    for block in (res or []):
        for item in (block or []):
            if item and len(item) >= 2 and item[1]:
                lines.append(item[1][0])
    return {"text": "\\n".join(lines) if lines else "Aucun texte détecté dans l'image."}

def handle_clip(args):
    import torch, open_clip
    from PIL import Image
    pair = MODELS.get("clip")
    if pair is None:
        model, _, preprocess = open_clip.create_model_and_transforms("ViT-B-32", pretrained="laion2b_s34b_b79k")
        tokenizer = open_clip.get_tokenizer("ViT-B-32")
        MODELS["clip"] = (model, preprocess, tokenizer)
    else:
        model, preprocess, tokenizer = pair
    labels = [x.strip() for x in str(args.get("descriptions", "")).split(",") if x.strip()]
    if not labels:
        return {"text": "Aucune description fournie."}
    image = preprocess(Image.open(args["image"])).unsqueeze(0)
    text = tokenizer(labels)
    with torch.no_grad():
        img_f = model.encode_image(image)
        txt_f = model.encode_text(text)
        img_f /= img_f.norm(dim=-1, keepdim=True)
        txt_f /= txt_f.norm(dim=-1, keepdim=True)
        probs = (100.0 * img_f @ txt_f.T).softmax(dim=-1)[0]
    lines = [f"- {label} : {p*100:.1f} %" for label, p in sorted(zip(labels, probs.tolist()), key=lambda x: -x[1])]
    return {"text": "\\n".join(lines)}

def handle_diffusers(args):
    import torch
    from diffusers import AutoPipelineForText2Image
    pipe = MODELS.get("diffusers")
    if pipe is None:
        device = "cuda" if torch.cuda.is_available() else "cpu"
        dtype = torch.float16 if device == "cuda" else torch.float32
        pipe = AutoPipelineForText2Image.from_pretrained("stabilityai/sd-turbo", torch_dtype=dtype)
        pipe.to(device)
        MODELS["diffusers"] = pipe
    out_path = args["out_path"]
    image = pipe(prompt=args["prompt"], num_inference_steps=2, guidance_scale=0.0).images[0]
    image.save(out_path)
    return {"text": f"Image générée : {out_path}", "image_path": out_path}

def handle_audio(args):
    with wave.open(args["audio"], "rb") as w:
        frames = w.getnframes()
        rate = w.getframerate()
        ch = w.getnchannels()
        return {"text": f"Canaux : {ch} | Fréquence : {rate} Hz | Durée : {frames/max(rate,1):.2f} s"}

HANDLERS = {
    "ping": lambda _: {"text": "pong"},
    "rag": handle_rag,
    "ocr": handle_ocr,
    "clip": handle_clip,
    "diffusers": handle_diffusers,
    "audio": handle_audio,
}

for line in sys.stdin:
    line = line.strip()
    if not line:
        continue
    req_id = None
    try:
        req = json.loads(line)
        req_id = req.get("id")
        task = req.get("task")
        fn = HANDLERS.get(task)
        if not fn:
            resp = {"id": req_id, "ok": False, "error": f"Tâche inconnue : {task}"}
        else:
            resp = {"id": req_id, "ok": True, **fn(req.get("args") or {})}
    except Exception as e:
        resp = {"id": req_id, "ok": False, "error": f"{e}"}
    sys.stdout.write(json.dumps(resp, ensure_ascii=False) + "\\n")
    sys.stdout.flush()
`;

class PythonWorker {
  constructor() {
    this.child = null;
    this.rl = null;
    this.pending = new Map();
    this.seq = 0;
  }

  isRunning() {
    return !!(this.child && this.child.exitCode === null && !this.child.killed);
  }

  ensure() {
    if (this.isRunning()) return;
    if (!pythonEnv.venvReady()) throw new Error('Environnement Python ELY non installé.');
    const child = spawn(pythonEnv.venvPython(), ['-u', '-c', WORKER_SCRIPT], {
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONUTF8: '1' },
    });
    this.child = child;
    child.unref();
    if (child.stdin && child.stdin.unref) child.stdin.unref();
    if (child.stdout && child.stdout.unref) child.stdout.unref();
    if (child.stderr && child.stderr.unref) child.stderr.unref();
    this.rl = readline.createInterface({ input: child.stdout, crlfDelay: Infinity });
    this.rl.on('line', (line) => {
      let msg;
      try { msg = JSON.parse(line); } catch { return; }
      const entry = this.pending.get(msg.id);
      if (!entry) return;
      this.pending.delete(msg.id);
      if (this.pending.size === 0 && child.stdout && child.stdout.unref) child.stdout.unref();
      clearTimeout(entry.timer);
      if (msg.ok) entry.resolve(msg);
      else entry.reject(new Error(msg.error || 'Erreur worker Python'));
    });
    const cleanup = (reason) => {
      if (this.rl) { try { this.rl.close(); } catch {} this.rl = null; }
      if (this.child === child) this.child = null;
      for (const [id, entry] of this.pending) {
        clearTimeout(entry.timer);
        entry.reject(new Error(reason));
        this.pending.delete(id);
      }
    };
    child.on('error', (err) => cleanup(`Worker Python arrêté (${err.message})`));
    child.on('close', () => cleanup('Worker Python fermé.'));
  }

  call(task, args = {}, { timeout = 180000 } = {}) {
    this.ensure();
    const id = ++this.seq;
    if (this.child && this.child.stdout && this.child.stdout.ref) this.child.stdout.ref();
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        if (this.pending.size === 0 && this.child && this.child.stdout && this.child.stdout.unref) this.child.stdout.unref();
        reject(new Error('Délai dépassé dans le worker Python.'));
      }, timeout);
      this.pending.set(id, { resolve, reject, timer });
      try {
        this.child.stdin.write(`${JSON.stringify({ id, task, args })}\n`, 'utf8');
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        reject(err);
      }
    });
  }

  stop() {
    if (this.rl) { try { this.rl.close(); } catch {} this.rl = null; }
    if (this.child && this.child.exitCode === null) {
      try { this.child.kill('SIGKILL'); } catch { /* ignoré */ }
    }
    this.child = null;
    for (const entry of this.pending.values()) clearTimeout(entry.timer);
    this.pending.clear();
  }
}

const worker = new PythonWorker();
module.exports = { PythonWorker, worker };
