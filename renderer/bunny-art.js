'use strict';
/* Bunny sur le bureau : son dessin, avec ses couleurs et ses accessoires.
 * La silhouette reste celle de bunny.json (common.js). Partagé avec l'aperçu des réglages. */

function mixColor(hex, other, amount) {
  const read = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const a = read(hex);
  const b = read(other);
  return '#' + a.map((v, i) => Math.round(v + (b[i] - v) * amount).toString(16).padStart(2, '0')).join('');
}
function luminance(hex) {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** Couleur de texte lisible sur une couleur donnée. */
const inkOn = (hex) => (luminance(hex) > 0.45 ? '#0d1017' : '#ffffff');

const ACCESSORY_LABELS = {
  none: 'Aucun', bowtie: 'Nœud papillon', glasses: 'Lunettes', hat: 'Haut-de-forme', scarf: 'Écharpe', headphones: 'Casque', crown: 'Couronne',
};

function accessoryParts(kind, accent, uid) {
  const dark = mixColor(accent, '#000000', 0.35);
  const back = {
    headphones: '<path d="M19 62C16 22 84 22 81 62" fill="none" stroke="#2b3145" stroke-width="4.5" stroke-linecap="round"/>',
  };
  const front = {
    none: '',
    bowtie: '<g class="bx-acc"><path d="M50 78L39 72.5V83.5ZM50 78L61 72.5V83.5Z" fill="' + accent + '" stroke="' + dark + '" stroke-width="1" stroke-linejoin="round"/>'
      + '<circle cx="50" cy="78" r="3" fill="' + dark + '"/></g>',
    glasses: '<g class="bx-acc" fill="none" stroke="' + accent + '" stroke-width="2"><circle cx="' + E.l + '" cy="' + E.y + '" r="7.6"/><circle cx="' + E.r + '" cy="' + E.y + '" r="7.6"/>'
      + '<path d="M' + (E.l + 7.6) + ' ' + (E.y - 1) + 'q1.4 -1.8 ' + (E.r - E.l - 15.2) + ' 0"/></g>',
    hat: '<g class="bx-acc"><rect x="40.5" y="23" width="19" height="17" rx="2" fill="#1d2233" stroke="rgba(255,255,255,.35)" stroke-width="1"/><rect x="40.5" y="33" width="19" height="4.5" fill="' + accent + '"/>'
      + '<rect x="34" y="38.5" width="32" height="5" rx="2.5" fill="#1d2233" stroke="rgba(255,255,255,.35)" stroke-width="1"/></g>',
    scarf: '<g class="bx-acc"><g clip-path="url(#clip' + uid + ')"><rect x="12" y="74" width="76" height="8.5" fill="' + accent + '"/></g>'
      + '<path d="M62 79l7 14h-8l-4-13z" fill="' + dark + '"/></g>',
    headphones: '<g class="bx-acc"><rect x="13.5" y="52" width="11" height="19" rx="5.5" fill="' + accent + '"/><rect x="75.5" y="52" width="11" height="19" rx="5.5" fill="' + accent + '"/></g>',
    crown: '<g class="bx-acc"><path d="M39 43L37 27L44.5 33.5L50 24L55.5 33.5L63 27L61 43Z" fill="#ffc14d" stroke="#d99a22" stroke-width="1.2" stroke-linejoin="round"/>'
      + '<circle cx="50" cy="37" r="2.6" fill="' + accent + '"/></g>',
  };
  return { back: back[kind] || '', front: front[kind] || '' };
}

/** Le SVG animé de Bunny. `uid` distingue les dégradés de deux dessins présents sur la même page. */
function buddySVG(look, uid) {
  const fur = look.fur;
  const top = mixColor(fur, '#ffffff', 0.12);
  const bottom = mixColor(fur, '#1b2440', 0.14);
  const fill = 'url(#fur' + uid + ')';
  const eye = look.eyes;
  const parts = accessoryParts(look.accessory, look.accent, uid);
  const eyeAt = (x) => '<ellipse cx="' + x + '" cy="' + E.y + '" rx="' + E.rx + '" ry="' + E.ry + '"/>'
    + '<circle class="bx-glint" cx="' + (x + 1.1) + '" cy="' + (E.y - 2.2) + '" r="1.15" fill="#fff"/>';
  const arc = (x, bend) => '<path d="M' + (x - 4.6) + ' ' + E.y + 'q4.6 ' + bend + ' 9.2 0"/>';
  const ear = (cls, d) => '<g class="bx-ear bx-' + cls + '"><path class="bx-line" d="' + d + '" fill="' + fill + '"/></g>';
  return '<svg viewBox="-8 -10 116 112" aria-hidden="true">'
    + '<defs><linearGradient id="fur' + uid + '" gradientUnits="userSpaceOnUse" x1="50" y1="8" x2="50" y2="88">'
    + '<stop offset="0" stop-color="' + top + '"/><stop offset="1" stop-color="' + bottom + '"/></linearGradient>'
    + '<clipPath id="clip' + uid + '"><path d="' + B_HEAD + '"/></clipPath></defs>'
    + '<ellipse class="bx-shadow" cx="50" cy="93" rx="23" ry="4"/>'
    + '<circle class="bx-halo" cx="50" cy="58" r="40" fill="none" stroke="' + look.accent + '" stroke-width="2.5"/>'
    + '<g class="bx-jump"><g class="bx-float">'
    + parts.back
    // Le contour de la tête passe sous les oreilles, pour ne pas tracer de trait à leur base.
    + '<path class="bx-line" d="' + B_HEAD + '" fill="' + fill + '"/>'
    + ear('ear-l', B_EAR_L) + ear('ear-r', B_EAR_R)
    + '<path d="' + B_HEAD + '" fill="' + fill + '"/>'
    + '<g class="bx-gaze" fill="' + eye + '">'
    + '<g class="bx-eyes-open">' + eyeAt(E.l) + eyeAt(E.r) + '</g>'
    + '<g class="bx-eyes-happy" fill="none" stroke="' + eye + '" stroke-width="3" stroke-linecap="round">' + arc(E.l, -6) + arc(E.r, -6) + '</g>'
    + '<g class="bx-eyes-sleep" fill="none" stroke="' + eye + '" stroke-width="2.4" stroke-linecap="round">' + arc(E.l, 4) + arc(E.r, 4) + '</g>'
    + '</g>'
    + '<ellipse class="bx-mouth" cx="50" cy="72.5" rx="3.6" ry="3.4" fill="' + eye + '"/>'
    + parts.front
    + '</g></g>'
    + '<g class="bx-dots" fill="' + look.accent + '"><circle cx="40" cy="2" r="3"/><circle cx="50" cy="-1.5" r="3"/><circle cx="60" cy="2" r="3"/></g>'
    + '<g class="bx-zzz" fill="' + look.accent + '"><text x="74" y="30" font-size="11">z</text><text x="82" y="19" font-size="14">z</text><text x="91" y="7" font-size="17">z</text></g>'
    + '<g class="bx-badge" transform="translate(87 24)"><circle class="bx-ping" r="11" fill="none" stroke="#ff8a3d" stroke-width="2"/>'
    + '<circle r="10.5" fill="#ff8a3d"/><rect x="-1.8" y="-6.5" width="3.6" height="8.5" rx="1.8" fill="#fff"/><circle cy="5.4" r="2.1" fill="#fff"/></g>'
    + '</svg>';
}
