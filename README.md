<div align="center">

# ELY

**Ton agent IA local. Il mesure ta machine, choisit les modèles qui lui conviennent, et travaille avec toi, sans rien envoyer sur internet.**

![Electron 45](https://img.shields.io/badge/Electron-45-47848F?logo=electron&logoColor=white)
![Node.js 22](https://img.shields.io/badge/Node.js-22-5FA04E?logo=nodedotjs&logoColor=white)
![Windows, Linux, macOS](https://img.shields.io/badge/Windows%20%C2%B7%20Linux%20%C2%B7%20macOS-lightgrey)
![100 % local](https://img.shields.io/badge/100%20%25-local-brightgreen)
![Dépendances d'exécution : 0](https://img.shields.io/badge/d%C3%A9pendances%20d'ex%C3%A9cution-0-blue)

</div>

<!--
  Captures d'écran : ajoute tes images dans docs/screenshots/ puis retire les marques de commentaire autour de ce bloc.

<p align="center">
  <img src="docs/screenshots/machine.png" width="48%" alt="Supervision de la machine">
  <img src="docs/screenshots/agent.png" width="48%" alt="Discussion avec Bunny">
</p>
-->

ELY est une application de bureau avec sa propre fenêtre et son installeur. Elle fait trois choses :

1. **Elle évalue ta machine** (processeur, mémoire, disque, carte graphique) et te conseille les modèles qui tourneront bien chez toi.
2. **Elle installe et teste les modèles** : une note sur 100 mesurée sur ton ordinateur, pas une promesse de fiche technique.
3. **Elle te laisse travailler avec Bunny**, un agent qui lit, cherche et écrit des fichiers dans un dossier de travail, avec ton accord pour tout ce qui modifie quelque chose.

 HEAD
L'interface est en français. Elle ne contacte aucun serveur : seul le moteur de modèles que tu choisis (Ollama, ou un serveur de ton réseau) télécharge ou exécute quoi que ce soit.

L'interface est en français. Elle ne contacte aucun serveur : seul le moteur de modèles que tu choisis (Ollama, ou un serveur de ton réseau) télécharge ou exécute quoi que ce soit, avec en option un serveur de voix de ton réseau pour Bunny.
 63c9089 (ELY 2.2.0 : Bunny sur le bureau, compétences, outils et corrections)

## Sommaire

- [Fonctionnalités](#fonctionnalités)
- [Installation](#installation)
- [Premiers pas](#premiers-pas)
- [Choisir son moteur : Ollama ou serveur compatible OpenAI](#choisir-son-moteur--ollama-ou-serveur-compatible-openai)
- [Bunny et ton contrôle](#bunny-et-ton-contrôle)
 HEAD

- [Bunny sur le bureau](#bunny-sur-le-bureau)
 63c9089 (ELY 2.2.0 : Bunny sur le bureau, compétences, outils et corrections)
- [Sécurité et vie privée](#sécurité-et-vie-privée)
- [Où sont mes données ?](#où-sont-mes-données-)
- [Architecture](#architecture)
- [Développer](#développer)
- [Feuille de route](#feuille-de-route)
- [Limites connues](#limites-connues)
- [Licence et remerciements](#licence-et-remerciements)

## Fonctionnalités

| | |
|---|---|
| **Benchmark de la machine** | Mesure la bande passante mémoire, la vitesse du processeur et l'écriture disque. Détecte la carte graphique (NVIDIA via `nvidia-smi`, AMD, Apple Silicon). |
| **Recommandations** | Un catalogue de 16 modèles locaux (de 0,8 à 122 milliards de paramètres) classés selon ta mémoire et ta carte graphique. Chaque modèle reçoit une vitesse estimée, tenant compte des modèles à experts (MoE) dont seule une partie des paramètres travaille. |
| **Installation guidée** | Téléchargement via Ollama avec progression, vitesse et annulation. |
| **Test d'un modèle** | Une note sur 100 : 60 pour l'usage des outils (5 mises en situation), 15 pour la logique, 25 pour la vitesse. La note mesurée remplace l'estimation. |
| **Agent Bunny** | Boucle d'agent jusqu'à 12 étapes, 8 outils, réponses en direct, raisonnement affiché à part, bouton Arrêter. |
 HEAD

| **Bunny sur le bureau** | Un compagnon animé et personnalisable, sans fenêtre, avec un petit chat, une voix et le micro en option. |
 63c9089 (ELY 2.2.0 : Bunny sur le bureau, compétences, outils et corrections)
| **Contrôle** | Trois politiques d'autorisation, annulation des modifications de fichiers, dossier de travail confiné. |
| **Supervision en direct** | Processeur, mémoire, carte graphique, VRAM, température, tokens par seconde, processus du moteur. |
| **Deux moteurs** | Ollama (par défaut) ou n'importe quel serveur compatible OpenAI : Basalt, llama.cpp, LM Studio, vLLM. |
| **Zéro dépendance d'exécution** | Aucun paquet npm embarqué hors Electron : le code est du JavaScript lisible, sans framework. |

## Installation

| Système | Fichier | Comment |
|---|---|---|
| Windows 10/11 | `ELY-Setup-x.y.z.exe` | Double-clique. Installation pour ton compte, sans droits administrateur, avec raccourcis. |
| Linux (Debian, Ubuntu…) | `ely_x.y.z_amd64.deb` | `sudo apt install ./ely_x.y.z_amd64.deb` |
| Linux (autres) | `ELY-x.y.z.AppImage` | `chmod +x ELY-x.y.z.AppImage` puis `./ELY-x.y.z.AppImage` |
| macOS | `.dmg` (Intel et Apple Silicon) | Produit par le workflow GitHub, voir [Développer](#développer). |

Les installeurs ne sont **pas signés** (une signature demande un certificat payant) :

- **Windows** : SmartScreen affiche « Windows a protégé votre PC ». Clique sur *Informations complémentaires*, puis *Exécuter quand même*.
- **macOS** : clic droit sur ELY → *Ouvrir*, ou `xattr -cr /Applications/ELY.app`.
- **Mise à jour** : relance simplement le nouvel installeur. Tes réglages et ton dossier de travail sont conservés.

Il faut aussi un moteur de modèles : [Ollama](https://ollama.com) (gratuit) ou un serveur compatible OpenAI. S'il manque, ELY te le signale ; le bouton **Installer Ollama** s'occupe du reste sous Windows quand `winget` est disponible.

## Premiers pas

1. **Modèles** → *Lancer le benchmark*. Sans lui, les notes sont des estimations.
2. Choisis un modèle (« Meilleur choix » est le plus adapté à ta machine) → **Installer**.
3. Une fois installé, **Tester** mesure vitesse, usage des outils et logique, et donne la note sur 100.
4. **Agent** → écris à Bunny. Il travaille dans `~/ELY-Atelier` par défaut (modifiable dans Réglages).
5. **Ma machine** suit la charge en direct pendant qu'il travaille.

Raccourcis : `1` Ma machine · `2` Modèles · `3` Agent · `4` Réglages · `Échap` ferme les fenêtres.

## Choisir son moteur : Ollama ou serveur compatible OpenAI

Réglages → **Moteur d'IA**.

**Ollama** (par défaut) : ELY installe, supprime et charge les modèles pour toi, et peut lancer le moteur.

**Serveur compatible OpenAI** : ELY se connecte à un serveur que tu lances toi-même. Il est pensé pour [Basalt](https://github.com/dunkman/Basalt-Ampere) mais fonctionne avec tout serveur qui expose `/v1/chat/completions`.

1. Lance ton serveur (par exemple `bin/basalt serve --config basalt_config.json`).
2. Dans ELY, choisis **Serveur OpenAI** et saisis l'adresse (boutons prêts à l'emploi : Basalt `:8080`, LM Studio `:1234`, vLLM `:8000`). N'écris pas `/v1` : ELY l'enlève.
3. Ajoute la clé API si ton serveur en exige une, et le nom du modèle s'il ne les liste pas (par exemple `Qwen4-35B-A3B`).
4. Clique sur **Tester la connexion**.

Le test vérifie, étape par étape : serveur joint, liste des modèles, réponse en continu, **appel d'outils** (indispensable pour que Bunny agisse sur les fichiers), lecture d'images, réglage de la réflexion. Chaque ligne orange ou rouge dit précisément ce qui manque.

| | Ollama | Serveur OpenAI |
|---|---|---|
| Installer, supprimer, charger des modèles | Oui | Non : depuis le programme du serveur |
| Lancer et arrêter le moteur | Oui | Non |
| Discussion, outils, test /100, supervision | Oui | Oui |
| Adresse | Celle d'Ollama (`127.0.0.1` par défaut) | Ta machine ou ton réseau local uniquement |

ELY refuse toute adresse publique et ne suit aucune redirection : un serveur ne peut pas le renvoyer vers internet. La clé API reste dans le processus principal et n'est jamais transmise à l'interface.

## Bunny et ton contrôle

Bunny dispose de huit outils :

| Outil | Rôle | Autorisation |
|---|---|---|
| `list_files` | Lister un dossier | Libre dans le dossier de travail |
| `read_file` | Lire un fichier | Libre dans le dossier de travail |
| `search_files` | Chercher du texte | Libre dans le dossier de travail |
| `write_file` | Créer ou remplacer un fichier | Demande ton accord |
| `edit_file` | Modifier un fichier | Demande ton accord |
| `run_command` | Exécuter une commande (60 s maximum) | Demande ton accord |
| `system_info` | Lire les infos de la machine | Libre |
| `current_time` | Donner la date et l'heure | Libre |

Réglages → **Politique d'autorisation** :

- **Toujours demander** (par défaut) : écrire, modifier et exécuter demandent ton accord, à chaque fois.
- **Écritures automatiques** : seules les commandes demandent ton accord.
- **Tout autoriser** : plus aucune question. Une fenêtre de confirmation s'affiche avant d'activer ce mode.

Dans tous les cas, les fichiers lus ou écrits restent dans le dossier de travail : les chemins qui en sortent, y compris par un lien symbolique, sont refusés. Les **commandes** s'exécutent avec tes droits et ne sont pas confinées au dossier, d'où l'accord demandé par défaut. Une modification de fichier s'annule depuis la carte de l'outil.

 HEAD
## Sécurité et vie privée

- **Aucun envoi de données.** ELY n'a ni compte, ni télémétrie, ni mise à jour automatique. Les connexions de fond de Chromium (mises à jour de composants, synchronisation, correcteur orthographique en ligne) sont désactivées, et vérifiées avec un journal réseau.
- **Fenêtre cloisonnée.** `sandbox`, `contextIsolation`, pas de `nodeIntegration`, toutes les permissions web refusées, navigation et nouvelles fenêtres bloquées, politique CSP stricte (`connect-src 'none'` côté interface).

## Bunny sur le bureau

Réglages → **Bunny sur le bureau** pose Bunny sur ton bureau, sans fenêtre ni fond. Un clic ouvre un petit chat relié au même agent et à la même conversation qu'ELY. Tu peux changer son nom, ses couleurs, son accessoire, sa taille, son caractère et sa voix (voix du système, Piper ou serveur de voix local). Détails dans [AMELIORATIONS.md](AMELIORATIONS.md).

## Compétences et outils personnalisés

Tu peux apprendre de nouvelles choses à Bunny avec des fichiers de consignes (`/nom` dans le chat) et des outils déclarés en JSON. Voir [AMELIORATIONS.md](AMELIORATIONS.md).

## Sécurité et vie privée

- **Aucun envoi de données.** ELY n'a ni compte, ni télémétrie, ni mise à jour automatique. Les connexions de fond de Chromium (mises à jour de composants, synchronisation, correcteur orthographique en ligne) sont désactivées, et vérifiées avec un journal réseau.
- **Fenêtre cloisonnée.** `sandbox`, `contextIsolation`, pas de `nodeIntegration`, permissions web refusées (seule exception : le micro pour Bunny, si tu configures la reconnaissance vocale), navigation et nouvelles fenêtres bloquées, politique CSP stricte (`connect-src 'none'` côté interface).
 63c9089 (ELY 2.2.0 : Bunny sur le bureau, compétences, outils et corrections)
- **Pont IPC en liste blanche.** L'interface n'appelle qu'une trentaine d'actions nommées, et le processus principal vérifie l'origine de chaque appel. Tout texte venu d'un modèle ou d'un serveur est échappé avant affichage.
- **Un seul lien externe** : la page de téléchargement d'Ollama.
- **Modèles locaux uniquement.** Les modèles « cloud » d'Ollama sont volontairement écartés du catalogue.
- **Aucune vérification TLS désactivée**, nulle part.

## Où sont mes données ?

| Quoi | Où |
|---|---|
| Réglages, benchmark, notes des modèles | `~/.ely` (Windows : `%USERPROFILE%\.ely`) |
 HEAD

| Personnalisation et place de Bunny | `~/.ely/companion.json` |
 63c9089 (ELY 2.2.0 : Bunny sur le bureau, compétences, outils et corrections)
| Dossier de travail de Bunny | `~/ELY-Atelier` par défaut |
| Fichiers mis de côté par « Vider l'atelier » | `~/.ely/corbeille` |
| Modèles | Gérés par Ollama (`~/.ollama/models`) |

La clé API d'un serveur externe est écrite **en clair** dans `settings.json`, avec des droits limités à ton compte (sous Windows, elle est protégée par ton dossier de profil). Désinstaller ELY ne supprime ni les réglages, ni le dossier de travail, ni les modèles.

## Architecture

```mermaid
flowchart LR
  UI["Interface<br/>renderer/"] <-->|"IPC en liste blanche<br/>preload.js"| MAIN["Processus principal<br/>main.js · src/app.js"]
  MAIN --> AGENT["Agent Bunny<br/>src/agent.js"]
  AGENT --> TOOLS["8 outils<br/>src/tools.js"]
  AGENT --> ENG{"Moteur"}
  ENG --> OLL["Ollama<br/>src/engine.js"]
  ENG --> OAI["Serveur compatible OpenAI<br/>src/engine-openai.js"]
  MAIN --> BENCH["Benchmark · recommandations · test<br/>bench · recommend · evaluate"]
  MAIN --> MON["Supervision<br/>monitor · hardware"]
```

Le moteur d'agent est écrit en Node.js, sans Python. Le connecteur OpenAI parle le même langage qu'Ollama vers le reste d'ELY : seul `src/engine-openai.js` connaît le format OpenAI (traduction des messages et des appels d'outils, lecture du flux SSE, séparation du texte de réflexion).

```
main.js · preload.js        Fenêtre Electron et pont sécurisé
src/
  app.js                    Contrôleur : état, réglages, tâches, liste blanche d'actions
  agent.js · tools.js       Boucle d'agent, outils, autorisations, annulation
  engine.js                 Client Ollama (chat en flux, téléchargement, état)
  engine-openai.js          Client de serveur compatible OpenAI + test de connexion
  bench.js · hardware.js    Benchmark et détection du matériel
  recommend.js · catalog.json   Choix des modèles, catalogue vérifié le 21/12/2026
  evaluate.js · monitor.js  Test d'un modèle, supervision en direct
renderer/                   Interface : HTML, CSS, JavaScript classique, polices intégrées
installer/ · scripts/       Installeur Windows (NSIS) et sa construction
tests/                      Tests Node et faux serveurs Ollama / OpenAI
```

## Développer

Prérequis : Node.js 22.

```bash
git clone https://github.com/TON-COMPTE/ely.git
cd ely
npm install
npm start          # lance ELY
 HEAD
npm test           # 44 tests, sans modèle ni réseau

npm test           # 79 tests, sans modèle ni réseau
 63c9089 (ELY 2.2.0 : Bunny sur le bureau, compétences, outils et corrections)
```

Construire les installeurs :

```bash
npm run dist:linux            # AppImage + .deb dans dist/
npm run dist:win-installer    # installeur Windows (nécessite makensis ; fonctionne aussi depuis Linux)
```

 HEAD
Le workflow `.github/workflows/build.yml` fabrique les installeurs Windows, macOS (`.dmg` Intel et Apple Silicon, signature ad hoc) et Linux : onglet **Actions** → *Construire les installeurs* → *Run workflow*, ou pousse une étiquette `v*`. Les fichiers sont à récupérer dans *Artifacts*.

Le workflow `.github/workflows/build.yml` fabrique les installeurs Windows, macOS (`.dmg` Intel et Apple Silicon, signature ad hoc) et Linux, puis publie une **Release** avec les fichiers et leurs empreintes SHA-256 :

```bash
git tag v2.1.0           # l'étiquette doit correspondre à la version de package.json
git push origin v2.1.0
```

Pour un simple essai sans Release : onglet **Actions** → *Construire les installeurs* → *Run workflow*. Les fichiers sont alors dans *Artifacts*.
 63c9089 (ELY 2.2.0 : Bunny sur le bureau, compétences, outils et corrections)

Variables utiles : `ELY_OLLAMA_URL` (autre adresse d'Ollama), `ELY_DATA_DIR` (autre dossier de réglages), `ELY_DEVTOOLS=1` (outils de développement), `ELY_NO_SANDBOX=1` (certains environnements Linux).

Les tests utilisent deux faux serveurs (`tests/fake-ollama.js`, `tests/fake-openai.js`) qui reproduisent les formats réels : flux, appels d'outils en fragments, images, clé API, serveur sans outils ni flux. Ils se lancent aussi seuls pour essayer l'interface sans modèle : `node tests/fake-openai.js 8080`.

## Feuille de route

Des idées, pas des promesses :

- [ ] Lire des images dans le chat (coller ou joindre une image) pour les modèles qui les acceptent
- [ ] Recherche web et lecture de pages, désactivées par défaut, avec accord par site
- [ ] Client MCP pour brancher des outils externes
- [ ] Historique des conversations enregistré, mémoire persistante
- [ ] Lecture de PDF et de documents Word, résumé automatique quand le contexte se remplit
- [ ] Contrôle d'applications à l'écran, avec liste d'applications autorisées, accord à chaque action et arrêt d'urgence
 HEAD
- [ ] Voix locale

- [x] Voix locale (Bunny sur le bureau)
 63c9089 (ELY 2.2.0 : Bunny sur le bureau, compétences, outils et corrections)

Principe retenu pour le web : après toute lecture de contenu venu d'internet, les actions sensibles redemandent ton accord, même en mode « Tout autoriser », pour limiter les consignes cachées dans les pages.

## Limites connues

- Les installeurs ne sont pas signés (voir [Installation](#installation)).
- Le catalogue de modèles est un instantané : les nouveaux modèles n'y apparaissent qu'avec une mise à jour d'ELY. Un modèle déjà présent dans Ollama s'affiche quand même.
- Les notes estimées sont une approximation. Seul **Tester** donne une note mesurée, et elle reflète l'usage d'agent sur un échantillon court, pas la qualité générale du modèle.
- Le connecteur OpenAI repose sur ce que le serveur sait faire : sans appel d'outils, Bunny peut discuter mais pas agir. Le test de connexion le dit.
 HEAD

- Bunny sur le bureau n'a été essayé que sous Linux, sur écran virtuel.
 63c9089 (ELY 2.2.0 : Bunny sur le bureau, compétences, outils et corrections)
- Linux est testé sous un écran virtuel, macOS n'est construit que par le workflow GitHub et n'a pas été essayé.

## Licence et remerciements

<!-- À compléter : choisis une licence (par exemple MIT) et ajoute un fichier LICENSE à la racine. -->
Licence : à définir.

- [Ollama](https://ollama.com), pour l'exécution et le téléchargement des modèles.
- [Basalt](https://github.com/dunkman/Basalt-Ampere), moteur d'inférence pour GPU NVIDIA, pris en charge via le connecteur OpenAI.
- [Electron](https://www.electronjs.org) et [electron-builder](https://www.electron.build).
- Polices Inter, Space Grotesk et JetBrains Mono, sous licence SIL OFL (fichiers de licence dans `renderer/fonts`).
- Mascotte **Bunny**, dessinée d'après `bunny.json` ; logo **ELY** fourni par l'auteur.
