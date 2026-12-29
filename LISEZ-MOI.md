# ELY — ton agent IA local

ELY mesure ta machine, te conseille les modèles d'IA qui lui conviennent, les installe, puis te laisse discuter avec **Bunny**, un agent qui lit, cherche et écrit des fichiers, lance des commandes et ouvre des applications.
Le modèle tourne sur ta machine ou ton réseau. Par défaut, les outils de Bunny ne vont pas sur internet (l'accès web est en option, voir plus bas). ELY dialogue avec le moteur de ton choix, sur ta machine ou ton réseau local : **Ollama** (par défaut) ou un **serveur compatible OpenAI** comme Basalt, llama.cpp, LM Studio ou vLLM. Seul Ollama télécharge des modèles, quand tu le demandes.

## Installer

| Système | Fichier | Comment |
|---|---|---|
| Windows 10/11 | `ELY-Setup-2.1.0.exe` | Double-clique. L'installation est faite pour ton compte, sans droits administrateur. Raccourcis dans le menu Démarrer et sur le Bureau. |
| Linux (Debian, Ubuntu…) | `ely_2.1.0_amd64.deb` | `sudo apt install ./ely_2.1.0_amd64.deb` |
| Linux (autres) | `ELY-2.1.0.AppImage` | `chmod +x ELY-2.1.0.AppImage` puis double-clic ou `./ELY-2.1.0.AppImage` |
| macOS | `.dmg` | À produire avec le workflow GitHub fourni (voir plus bas). Glisse ELY dans Applications. |

**Les installeurs ne sont pas signés** (la signature coûte un certificat payant). Au premier lancement :

- **Windows** : SmartScreen affiche « Windows a protégé votre PC ». Clique sur « Informations complémentaires », puis « Exécuter quand même ».
- **macOS** : Gatekeeper refuse d'ouvrir l'app. Fais un clic droit sur ELY → « Ouvrir », ou lance `xattr -cr /Applications/ELY.app` dans un terminal.
- **Linux** : rien de particulier.

L'installeur pèse environ 100 Mo : il embarque sa propre fenêtre (Electron). Python n'est plus nécessaire.

## Ollama (moteur des modèles)

ELY s'appuie sur [Ollama](https://ollama.com), gratuit, pour exécuter les modèles. S'il n'est pas installé, ELY te le signale et le bouton **Installer Ollama** lance la procédure : sous Windows, une fenêtre `winget` quand il est disponible ; sinon la page de téléchargement d'Ollama s'ouvre (sous Linux, ELY affiche aussi la commande à exécuter). Si Ollama est installé mais arrêté, **Lancer le moteur** le démarre.

## Utiliser Basalt, llama.cpp, LM Studio ou vLLM à la place d'Ollama

Réglages → **Moteur d'IA** → **Serveur OpenAI**.

1. Lance ton serveur toi-même (par exemple `bin/basalt serve --config basalt_config.json` pour Basalt) : ELY ne le démarre ni ne l'arrête.
2. Indique son adresse (boutons prêts à l'emploi : Basalt `http://127.0.0.1:8080`, LM Studio `:1234`, vLLM `:8000`). Seules les adresses de ta machine ou de ton réseau local sont acceptées (`127.0.0.1`, `localhost`, `192.168.x.x`…) : ELY refuse tout serveur sur internet. Écris l'adresse sans `/v1` (ELY l'enlève si tu la mets).
3. Renseigne la **clé API** seulement si ton serveur en demande une. Elle est gardée sur ton ordinateur et n'est jamais renvoyée à l'interface.
4. Renseigne le **nom du modèle** si le serveur ne liste pas ses modèles (par exemple `Qwen4-35B-A3B`, ou l'alias de ton `basalt_config.json`).
5. Clique sur **Tester la connexion**. ELY vérifie : serveur joint, liste des modèles, réponse en continu, **appel d'outils** (indispensable pour que Bunny agisse sur les fichiers), lecture d'images, réglage de la réflexion. Un résultat orange ou rouge dit précisément ce qui manque.

Dans ce mode, ELY ne télécharge, ne supprime ni ne charge de modèle : les boutons correspondants disparaissent, et les modèles se gèrent depuis le programme du serveur. Les pages **Modèles** (liste, test /100, note mesurée), **Agent** et **Ma machine** fonctionnent normalement. La taille du contexte se règle dans le serveur ; le réglage « Fenêtre de contexte » d'ELY sert seulement à tronquer l'historique et à afficher le compteur.

## Prise en main

1. **Modèles** → *Lancer le benchmark* : ELY mesure la mémoire, le processeur et le disque. Sans benchmark, les notes sont des estimations d'après ta configuration.
2. Choisis un modèle (« Meilleur choix » est le plus adapté à ta machine) → **Installer**. Le téléchargement peut être long : ELY affiche la progression et la vitesse.
3. Une fois installé, **Tester** mesure ce modèle sur ta machine : vitesse, usage des outils, logique. La note /100 remplace alors l'estimation.
4. **Agent** → écris à Bunny. Il travaille dans ton **dossier de travail** : `~/ELY-Atelier` par défaut, modifiable dans Réglages.
5. **Ma machine** montre en direct le processeur, la mémoire, la carte graphique et les processus Ollama.

Raccourcis : `1` Ma machine · `2` Modèles · `3` Agent · `4` Réglages · `Échap` ferme les fenêtres.

## Ce que Bunny peut faire, et ton contrôle

Bunny peut lister, lire et chercher des fichiers (texte, PDF, Word, Excel), en écrire et en modifier, exécuter des commandes (au premier plan 60 secondes au plus, ou en arrière-plan), ouvrir des applications, des fichiers et des dossiers, et lire les infos de la machine et l'heure.

Réglages → **Fichiers et commandes** : ajoute des dossiers en lecture seule ou en modification, choisis le terminal (Windows) et le nombre d'étapes.

Réglages → **Politique d'autorisation** :

- **Toujours demander** (par défaut) : écrire, modifier, exécuter et ouvrir demandent ton accord, à chaque fois.
- **Écritures automatiques** : seules les écritures dans l'atelier passent sans question.
- **Tout autoriser** : plus de question pour agir. Une fenêtre de confirmation s'affiche avant d'activer ce mode, car une commande mal choisie peut effacer ou modifier des données de ta machine.

Dans tous les cas, **lire hors des dossiers autorisés demande ton accord**, et les outils de fichiers n'y écrivent jamais. Les réglages d'ELY (et tes clés) leur sont fermés. Les **commandes**, elles, s'exécutent avec tes droits et ne sont pas confinées aux dossiers : c'est la raison pour laquelle elles demandent ton accord par défaut.
Une modification de fichier peut être annulée depuis la carte de l'outil ou la notification qui suit. Le bouton **Arrêter** interrompt Bunny à tout moment.

Les modèles « cloud » d'Ollama sont volontairement écartés : ELY ne propose que des modèles qui tournent sur ta machine.

## Accès web (en option)

Réglages → **Accès à internet**. Désactivé par défaut.

- Bunny peut alors **lire une page** publique. Pour qu'il puisse **chercher**, ajoute une clé API Ollama (compte gratuit, `ollama.com/settings/keys`) ou l'adresse de ton **SearXNG**.
- La première page d'un site et la première recherche demandent ton accord (sauf en « Tout autoriser »).
- Dès que Bunny a lu tes fichiers, chaque requête web est montrée en entier avant de partir.
- Dès qu'il a lu une page web, il redemande ton accord avant d'écrire, de modifier ou d'exécuter.
- Ta machine et ton réseau local sont refusés. Détails dans `README.md`.

## Où sont mes données ?

- Réglages, benchmark, notes des modèles : `~/.ely` (Windows : `%USERPROFILE%\.ely`).
- Dossier de travail de Bunny : `~/ELY-Atelier` par défaut.
- Corbeille d'ELY (fichiers de l'atelier mis de côté par « Vider l'atelier ») : `~/.ely/corbeille`.
- Modèles : gérés par Ollama (`~/.ollama/models`).

Désinstaller ELY ne supprime **ni** les réglages, **ni** le dossier de travail, **ni** les modèles d'Ollama.

## Construire depuis les sources

Prérequis : Node.js 22.

```bash
npm install
npm start            # lance ELY en développement
npm test             # 144 tests (moteurs, sécurité des outils, fichiers et commandes, accès web, flux de l'app)
npm run dist:linux   # AppImage + .deb dans dist/
npm run dist:win-installer   # installeur Windows (nécessite makensis ; fonctionne aussi depuis Linux)
```

Le workflow GitHub `.github/workflows/build.yml` construit les installeurs Windows (électron-builder / NSIS), macOS (`.dmg` Intel et Apple Silicon, signature ad hoc) et Linux. Pousse le dépôt sur GitHub, ouvre l'onglet **Actions**, lance « Construire les installeurs » et télécharge les fichiers dans *Artifacts*.

Variables utiles pour les essais : `ELY_OLLAMA_URL` (autre adresse d'Ollama), `ELY_DATA_DIR` (autre dossier de réglages), `ELY_DEVTOOLS=1` (outils de développement), `ELY_NO_SANDBOX=1` (certains environnements Linux sans bac à sable).

## À savoir

- La sélection de modèles vient d'un catalogue (`src/catalog.json`, vérifié le 21/12/2026). Les nouveaux modèles n'y apparaissent qu'avec une mise à jour d'ELY ; un modèle déjà installé dans Ollama apparaît quand même dans la liste.
- Les notes estimées sont une approximation (taille du modèle, mémoire, bande passante mesurée). Seul le bouton **Tester** donne une note mesurée.
- Le connecteur « serveur compatible OpenAI » a été testé avec un faux serveur (flux, appels d'outils en fragments, images, clé API, serveur sans outils ni flux), pas encore avec un vrai Basalt. Si le test de connexion signale un problème, note le message exact : c'est ce qui permet de l'ajuster.
- Mascotte Bunny : modèle officiel `bunny.json` (v1), exportable en SVG depuis les Réglages.
- Polices intégrées (Inter, Space Grotesk, JetBrains Mono) sous licence SIL OFL, avec leurs fichiers de licence dans `renderer/fonts`.
