'use strict';
/* Réglages de Bunny sur le bureau : apparence, voix, micro, avec un aperçu animé. */

let cmp = null;            // réglages reçus du programme
let cmpPreviewState = 'idle';

function applyCompanion(look) {
  const redraw = !cmp || ['fur', 'eyes', 'accent', 'accessory'].some((key) => cmp[key] !== look[key]);
  cmp = look;
  Voice.configure({ ...look, voice_enabled: true }); // le bouton « Écouter » marche même voix coupée
  const preview = $('#cmpPreview');
  if (redraw) preview.innerHTML = buddySVG(look, 'preview');
  preview.classList.toggle('still', look.animations === false);
  for (const sw of $$('[data-bunny-switch]')) sw.setAttribute('aria-checked', String(!!look[sw.dataset.bunnySwitch]));
  for (const button of $$('[data-bunny]')) button.classList.toggle('active', look[button.dataset.bunny] === button.dataset.value);
  for (const field of $$('[data-cmp]')) {
    // Un champ en cours de saisie n'est pas écrasé.
    if (document.activeElement === field && field.tagName !== 'SELECT') continue;
    if (field.dataset.cmp === 'piper_preset') continue;
    field.value = look[field.dataset.cmp];
  }
  const presetSel = $('#cmp_piper_preset');
  if (presetSel) {
    const presets = look.piper_presets || [];
    setHTML(presetSel, presets.map((p) => '<option value="' + esc(p.id) + '">' + esc(p.label) + '</option>').join(''));
    presetSel.value = look.piper_preset || 'siwis';
  }
  const customRow = $('#cmpPiperCustomRow');
  if (customRow) customRow.hidden = (look.piper_preset || 'siwis') !== 'custom';
  for (const key of ['voice_rate', 'voice_pitch', 'volume']) {
    $('#cmp_' + key + '_val').textContent = fmtDec(look[key], 2);
    paintRange($('#cmp_' + key));
  }
  const piperEl = $('#cmp_piper_path');
  if (piperEl) {
    const prog = look.piper_program || {};
    if (look.piper_path) {
      piperEl.textContent = prog.found ? look.piper_path : 'Fichier introuvable : ' + look.piper_path;
      piperEl.classList.toggle('missing', !prog.found);
    } else if (prog.found) {
      const tag = prog.source === 'bundled' ? 'Intégré à ELY' : prog.source === 'venv' ? 'Installé dans ELY' : 'Détecté sur la machine';
      piperEl.textContent = tag + ' (' + prog.path + ')';
      piperEl.classList.remove('missing');
    } else {
      piperEl.textContent = 'Non détecté — installe piper-tts ou choisis piper.exe';
      piperEl.classList.add('missing');
    }
  }
  for (const key of ['piper_voice', 'whisper_path', 'whisper_model']) {
    const el = $('#cmp_' + key);
    const value = look[key];
    el.textContent = value ? (look.files[key] ? value : 'Fichier introuvable : ' + value) : 'Aucun';
    el.classList.toggle('missing', !!value && !look.files[key]);
  }
  for (const block of $$('[data-engine]')) block.hidden = block.dataset.engine !== look.voice_engine;
  $('#cmpEngineHint').textContent = look.voice_engine === 'system' ? 'Prête tout de suite, mais un peu robotique'
    : look.voice_engine === 'piper' ? 'Naturelle et entièrement sur ta machine' : 'La plus réaliste, avec ton propre serveur';
  fillVoices();
}

function fillVoices() {
  const select = $('#cmp_voice_name');
  const voices = Voice.systemVoices().slice().sort((a, b) => Number(b.lang.startsWith('fr')) - Number(a.lang.startsWith('fr')) || a.name.localeCompare(b.name));
  const html = voices.length
    ? '<option value="">Automatique (français)</option>' + voices.map((v) => '<option value="' + esc(v.name) + '">' + esc(v.name + ' — ' + v.lang) + '</option>').join('')
    : '<option value="">Aucune voix installée</option>';
  setHTML(select, html);
  select.value = cmp && voices.some((v) => v.name === cmp.voice_name) ? cmp.voice_name : '';
}

async function refreshCompanion() {
  const look = await act('companion', {}, { quiet: true });
  if (look) applyCompanion(look);
}

async function saveCompanion(changes) {
  const look = await act('companionSet', changes);
  if (look === undefined) {
    await refreshCompanion();
    return false;
  }
  applyCompanion(look);
  savedFlash();
  return true;
}

function testVoice() {
  Voice.stop();
  Voice.retry();
  Voice.say('Salut, moi c’est ' + cmp.name + '. Voilà à quoi ressemble ma voix.');
}

function setPreview(state) {
  cmpPreviewState = state;
  $('#cmpPreview').dataset.state = state;
  for (const button of $$('[data-preview]')) button.classList.toggle('active', button.dataset.preview === state);
}

function initCompanionSettings() {
  $('#cmp_accessory').innerHTML = Object.entries(ACCESSORY_LABELS).map(([value, label]) => '<option value="' + value + '">' + label + '</option>').join('');
  Voice.on('level', (level) => {
    const mouth = $('#cmpPreview .bx-mouth');
    if (mouth) mouth.style.transform = 'scaleY(' + (0.15 + level * 0.95).toFixed(2) + ')';
  });
  Voice.on('state', (on) => { $('#cmpPreview').dataset.state = on ? 'talk' : cmpPreviewState; });
  Voice.on('error', (message) => toast('err', esc(message)));
  if (window.speechSynthesis) speechSynthesis.addEventListener('voiceschanged', () => { if (cmp) fillVoices(); });

  const card = $('#companionCard');
  card.addEventListener('click', async (e) => {
    const el = e.target.closest('button');
    if (!el || !cmp) return;
    const d = el.dataset;
    if (d.bunnySwitch) {
      await saveCompanion({ [d.bunnySwitch]: !cmp[d.bunnySwitch] });
      sfx('toggle');
    } else if (d.bunny) {
      await saveCompanion({ [d.bunny]: d.value });
      sfx('toggle');
    } else if (d.preview) {
      setPreview(d.preview);
    } else if (d.bunnyPick) {
      const look = await act('companionPick', { key: d.bunnyPick });
      if (look !== undefined) applyCompanion(look);
    } else if (d.bunnyClear) {
      await saveCompanion({ [d.bunnyClear]: '' });
    } else if ('bunnyTest' in d) {
      testVoice();
    } else if ('bunnyReset' in d) {
      await act('companionReset', {});
    }
  });
  card.addEventListener('input', (e) => {
    const field = e.target;
    if (field.type === 'range') {
      $('#' + field.id + '_val').textContent = fmtDec(+field.value, 2);
      paintRange(field);
    }
  });
  card.addEventListener('change', (e) => {
    const key = e.target.dataset.cmp;
    if (!key) return;
    saveCompanion({ [key]: e.target.type === 'range' ? Number(e.target.value) : e.target.value });
  });
  refreshCompanion();
}
