'use strict';
// Mesures rapides de la machine : mémoire, processeur, disque.
// Les mesures de mémoire et de calcul tournent dans des threads (worker_threads)
// pour occuper plusieurs cœurs sans bloquer l'application.
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { Worker } = require('node:worker_threads');

const config = require('./config');
const hardware = require('./hardware');

const WORKER_CODE = `
const { workerData, parentPort } = require('node:worker_threads');
const crypto = require('node:crypto');
const { kind, seconds, mib } = workerData;
const now = () => Number(process.hrtime.bigint()) / 1e9;
const deadline = now() + seconds;
let done = 0;
if (kind === 'memory') {
  const size = mib * 1024 * 1024;
  const src = Buffer.alloc(size, 1), dst = Buffer.alloc(size, 2);
  while (now() < deadline) { src.copy(dst); done += size; }
} else {
  const block = crypto.randomBytes(1024 * 1024);
  while (now() < deadline) { crypto.createHash('sha256').update(block).digest(); done += block.length; }
}
parentPort.postMessage(done);
`;

async function parallel(count, kind, seconds, mib = 0) {
  const start = process.hrtime.bigint();
  const results = await Promise.all(Array.from({ length: count }, () => new Promise((resolve, reject) => {
    const worker = new Worker(WORKER_CODE, { eval: true, workerData: { kind, seconds, mib } });
    worker.once('message', resolve);
    worker.once('error', reject);
  })));
  const elapsed = Number(process.hrtime.bigint() - start) / 1e9;
  return { total: results.reduce((a, b) => a + b, 0), elapsed };
}

/** Débit de copie mémoire en Go/s. */
async function memoryBandwidth(threads, mib, seconds = 1.2) {
  const { total, elapsed } = await parallel(threads, 'memory', seconds, mib);
  return total / elapsed / 1e9;
}

/** Débit SHA-256 en Mo/s : indicateur de puissance de calcul. */
async function cpuSpeed(threads, seconds = 1.0) {
  const { total, elapsed } = await parallel(threads, 'cpu', seconds);
  return total / elapsed / 1e6;
}

/** Débit d'écriture en Mo/s dans le dossier de données d'ELY. */
function diskWrite(mib = 256) {
  const block = crypto.randomBytes(4 * 1024 * 1024);
  const file = path.join(config.dataDir(), `bench-${process.pid}-${Date.now()}.tmp`);
  const fd = fs.openSync(file, 'w');
  try {
    const start = process.hrtime.bigint();
    for (let i = 0; i < mib / 4; i++) fs.writeSync(fd, block);
    fs.fsyncSync(fd);
    const seconds = Number(process.hrtime.bigint() - start) / 1e9;
    return (mib * 1.048576) / seconds;
  } finally {
    fs.closeSync(fd);
    try { fs.rmSync(file, { force: true }); } catch { /* déjà supprimé */ }
  }
}

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

async function run(progress = () => {}) {
  progress('Détection du matériel', 5);
  const hw = await hardware.detect();

  progress('Mesure du débit mémoire', 30);
  const threads = Math.max(1, Math.min(hw.cpu.cores, 4));
  const mib = hw.ram_free_gb > 3 ? 64 : 16;
  const bandwidth = await memoryBandwidth(threads, mib);

  progress('Mesure du processeur', 60);
  const single = await cpuSpeed(1, 0.6);
  const multi = await cpuSpeed(hw.cpu.threads, 1.0);

  progress('Mesure du disque', 85);
  let disk = null;
  if (hardware.diskFreeGb(config.dataDir()) > 1) {
    try {
      disk = Math.round(diskWrite());
    } catch {
      disk = null;
    }
  }

  progress('Terminé', 100);
  return {
    hardware: hw,
    bench: {
      memory_gbps: Math.round(bandwidth * 10) / 10,
      cpu_single_mbps: Math.round(single),
      cpu_multi_mbps: Math.round(multi),
      disk_write_mbps: disk,
      date: stamp(),
    },
  };
}

module.exports = { run, memoryBandwidth, cpuSpeed, diskWrite, stamp };
