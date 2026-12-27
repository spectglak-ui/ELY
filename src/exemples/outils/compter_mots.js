// Script de l'outil « compter_mots » : le premier argument est le fichier à analyser.
const fs = require('node:fs');

const text = fs.readFileSync(process.argv[2], 'utf8');
const words = text.split(/\s+/).filter(Boolean).length;
const lines = text ? text.replace(/\n$/, '').split('\n').length : 0;
console.log(`${words} mots, ${lines} lignes, ${text.length} caractères`);
