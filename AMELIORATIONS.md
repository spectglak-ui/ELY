# Bunny sur le bureau, compétences, outils et corrections

## Bunny sur le bureau

Pour l'activer : Réglages → **Bunny sur le bureau** → « Afficher Bunny sur le bureau ».
Bunny est posé sur le bureau, sans fenêtre ni fond.

| Geste | Effet |
|---|---|
| Clic sur Bunny | ouvre ou ferme le petit chat |
| Glisser Bunny | le déplace ; sa place est gardée |
| Clic droit | petit chat, nouvelle conversation, voix, taille, Personnaliser, Ouvrir ELY, Masquer, Quitter |
| Ctrl + Maj + B (⌘ + Maj + B sur Mac) | ouvre ou ferme le petit chat |

- C'est **la même conversation et le même agent** que dans ELY : outils, compétences (`/nom`), accords, annulation.
- Quand une action demande ton accord, Bunny affiche la commande ou le contenu exact. Les boutons s'activent après un court instant, pour éviter un clic par réflexe.
- Fermer la fenêtre d'ELY ne ferme pas Bunny. Pour tout arrêter : clic droit → **Quitter ELY**.
- À personnaliser : nom, couleur du pelage, des yeux et des accessoires, accessoire, taille, personnalité.

### Sa voix

| Type de voix | Ce qu'il faut | Résultat |
|---|---|---|
| **Ordinateur** (par défaut) | rien : les voix installées dans Windows, macOS ou Linux | dépend de ton système, souvent assez mécanique |
| **Piper** | Python, puis les deux commandes ci-dessous | voix naturelle, sans Internet |
| **Serveur local** | un serveur compatible `/v1/audio/speech` sur ta machine ou ton réseau (Chatterbox, LocalAI…) | le plus réaliste, et une voix sur mesure si le serveur sait la créer |

```
pip install piper-tts
python -m piper_tts.download_voices fr_FR-siwis-medium
```

Choisis ensuite le programme `piper` (dossier `Scripts` de Python sous Windows) et le fichier `.onnx` téléchargé.
Débit, hauteur et volume se règlent, avec un bouton **Écouter**. Bunny ne lit à voix haute que les réponses aux demandes faites sur le bureau.

### Lui parler au micro

Le micro reste bloqué tant que [whisper.cpp](https://github.com/ggml-org/whisper.cpp) n'est pas configuré
(programme `whisper-cli` et un modèle comme `ggml-small.bin`). La parole est transcrite sur ta machine.

### Autres changements liés

- L'installeur Windows demande maintenant de quitter ELY s'il tourne encore (Bunny le garde ouvert).
- Sous Linux avec Wayland, ELY redémarre tout seul sous XWayland : sans cela, Bunny ne peut ni se placer ni recevoir les clics.

## Ajouter une compétence

Une compétence est un fichier `.md` de consignes, dans `~/.ely/extensions/competences/`
(Réglages → Compétences & outils → Ouvrir le dossier).

```markdown
---
nom: traduction_pro
description: Traduire un document en anglais professionnel
---
Lis le fichier demandé, traduis-le sans rien résumer, puis enregistre le résultat avec le suffixe « .en.md ».
```

Bunny voit seulement le nom et la description, et charge le reste quand il en a besoin (cela économise le contexte).
Tu peux aussi l'appeler toi-même : `/traduction_pro rapport.md`. C'est le plus fiable avec un petit modèle,
et cela marche même avec un modèle sans outils.

## Ajouter un outil

Un outil est un fichier `.json` dans `~/.ely/extensions/outils/`, avec son script à côté.

```json
{
  "nom": "compter_mots",
  "description": "Compte les mots d'un fichier texte du dossier de travail.",
  "parametres": { "fichier": { "type": "chemin", "description": "Fichier à analyser", "obligatoire": true } },
  "commande": ["{node}", "{dossier}/compter_mots.js", "{fichier}"],
  "delai_s": 30,
  "accord": true
}
```

| Champ | Rôle |
|---|---|
| `nom` | minuscules, chiffres, `_` |
| `parametres` | type `texte`, `nombre`, `booleen` ou `chemin` (un `chemin` ne peut pas sortir du dossier de travail) |
| `commande` | le programme puis ses arguments, un par élément ; lancé sans shell, depuis le dossier de travail |
| `{node}` | le Node.js embarqué dans ELY : rien à installer |
| `{dossier}` | le dossier `outils` |
| `delai_s` | 1 à 600 secondes (60 par défaut) |
| `accord` | `false` pour ne plus demander ton accord (outils en lecture seule uniquement) |

Règles : le script vient avant les paramètres (pas de `sh -c`, `python -c`, `cmd /c`) ; avec PowerShell, utilise `-File`.
Garde les scripts dans `{dossier}`, jamais dans le dossier de travail : Bunny pourrait les modifier.
Ces règles évitent qu'un argument du modèle soit exécuté comme du code, mais ce n'est pas un bac à sable :
un outil s'exécute avec tes droits. N'ajoute que des fichiers que tu as lus.

Un fichier mal écrit est signalé dans Réglages, les autres restent utilisables.

## Corrections

| Problème | Correction |
|---|---|
| Le dossier personnel pouvait servir d'atelier : « Vider » déplaçait alors `.bashrc`, `.config`… et échouait à mi-chemin | Refusé, ainsi que tout dossier contenant `~/.ely` |
| Un second « Vider l'atelier » supprimait définitivement la première sauvegarde | Les sauvegardes sont conservées dans `~/.ely/corbeille` (à vider à la main) |
| « Annuler » écrasait les changements faits depuis | Refus si le fichier a changé |
| `edit_file` échouait sur les fichiers Windows (CRLF) et retirait la marque BOM | Corrigé |
| Un processus détaché bloquait l'agent au-delà du délai | Corrigé |
| Accents abîmés dans la sortie des commandes | Corrigé |
| Commande en échec affichée « Terminé » ; lecture d'un fichier commençant par « Erreur » affichée en erreur | Statut réel |
| Matériel redétecté deux fois par message tant qu'aucun benchmark n'était fait | Mis en mémoire |
| Gros résultats d'outils dépassant le contexte | Raccourcis |
| La recherche figeait l'application | Elle rend la main et s'arrête avec « Arrêter » |
| « Annuler » perdu après restauration d'une conversation | Corrigé |

## À vérifier sous Windows (non testé ici)

- Bunny : fond transparent, clics qui traversent autour de lui, déplacement, icône près de l'horloge, raccourci clavier.
- Bunny : écouter ta voix choisie et essayer le micro (testés ici avec des programmes de remplacement, sauf Piper avec une voix d'essai).
- L'installeur quand ELY est déjà ouvert.
- Bouton **Installer Ollama** avec `winget` : les guillemets passés à `cmd.exe` semblaient mal échappés.
- `run_command` : `cmd` ne cherche plus les programmes dans le dossier de travail. Un script local s'appelle avec `.\script.bat`.

## Linux (essais faits sous écran virtuel)

- X11 : essayé de bout en bout.
- Wayland : ouverture du chat et saisie essayées avec le compositeur Weston uniquement. Sous GNOME et KDE, vérifie surtout le placement et le déplacement.
  Le raccourci clavier peut ne répondre que lorsqu'une fenêtre d'ELY est active.

