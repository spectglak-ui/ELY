'use strict';
/* Ce que Bunny dit à voix haute : le texte d'une réponse sans le code ni la mise en forme,
 * découpé en phrases pour commencer à parler avant la fin de la réponse. */

function speakable(markdown) {
  return String(markdown)
    .replace(/```[\s\S]*?(```|$)/g, ' Le code est dans le chat. ')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\b(?:https?|file):\/\/\S+/g, 'un lien')
    .replace(/`([^`\n]*)`/g, '$1')
    .replace(/(\*\*|__|~~)/g, '')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+•])\s+/gm, '')
    .replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, ' ')
    .replace(/\|/g, ', ')
    .replace(/[*#_]+(?=\s|$)|(^|\s)[*_]+/g, '$1')
    .replace(/[\p{Extended_Pictographic}\u{FE0F}\u{200D}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Prend la prochaine phrase complète de `raw` à partir de `from`.
 * @returns {{text: string, next: number}|null} null tant qu'aucune phrase n'est terminée
 */
function nextSentence(raw, from, final = false) {
  if (from >= raw.length) return null;
  const ends = /[.!?…]+["»”)\]]*(?=\s)|\n+/g;
  ends.lastIndex = from;
  let match;
  while ((match = ends.exec(raw))) {
    const next = match.index + match[0].length;
    // Jamais au milieu d'un bloc de code.
    if ((raw.slice(0, next).match(/```/g) || []).length % 2) continue;
    // Les fragments très courts (« 1. », « Ok. ») sont dits avec la suite.
    if (raw.slice(from, next).trim().length < 12) continue;
    return { text: speakable(raw.slice(from, next)), next };
  }
  return final ? { text: speakable(raw.slice(from)), next: raw.length } : null;
}

if (typeof module !== 'undefined') module.exports = { speakable, nextSentence };
