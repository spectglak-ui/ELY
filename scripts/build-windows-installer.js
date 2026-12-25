'use strict';
// Construit l'installeur Windows : application décompressée (electron-builder) puis NSIS (makensis).
// Utilisation : npm run dist:win-installer   (makensis doit être installé et dans le PATH)
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const version = require(path.join(root, 'package.json')).version;
const appDir = path.join(root, 'dist', 'win-unpacked');
const out = path.join(root, 'dist', `ELY-Setup-${version}.exe`);
const run = (cmd, args) => {
  const r = spawnSync(cmd, args, { cwd: root, stdio: 'inherit', shell: process.platform === 'win32' });
  if (r.status !== 0) {
    console.error(`Échec : ${cmd} ${args.join(' ')}`);
    process.exit(r.status || 1);
  }
};

fs.rmSync(appDir, { recursive: true, force: true });
run('npx', ['electron-builder', '--win', 'dir', '--publish', 'never']);
run('makensis', [`-DVERSION=${version}`, `-DAPPDIR=${appDir}`, `-DOUTFILE=${out}`, `-DICON=${path.join(root, 'build', 'ely.ico')}`, path.join(root, 'installer', 'windows.nsi')]);
console.log(`Installeur prêt : ${out}`);
