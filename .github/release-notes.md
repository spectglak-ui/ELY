## Installer

| Système | Fichier |
|---|---|
| Windows 10/11 | `ELY-Setup-….exe` : double-clique, aucune autorisation d'administrateur n'est demandée |
| Linux (Debian, Ubuntu…) | `ely_…_amd64.deb` : `sudo apt install ./ely_…_amd64.deb` |
| Linux (autres) | `ELY-….AppImage` : `chmod +x` puis lance-le |
| macOS | `ELY-….dmg` (Intel et Apple Silicon) : glisse ELY dans Applications |

**Les installeurs ne sont pas signés.** Au premier lancement :

- **Windows** : SmartScreen affiche « Windows a protégé votre PC » → *Informations complémentaires* → *Exécuter quand même*.
- **macOS** : clic droit sur ELY → *Ouvrir*, ou `xattr -cr /Applications/ELY.app`.

Il faut aussi un moteur de modèles : [Ollama](https://ollama.com), ou un serveur compatible OpenAI (Basalt, llama.cpp, LM Studio, vLLM) à brancher dans *Réglages → Moteur d'IA*.

Pour vérifier un téléchargement, compare son empreinte avec `SHA256SUMS.txt` (sous PowerShell : `Get-FileHash fichier`). Une mise à jour s'installe par-dessus la version précédente : réglages et dossier de travail sont conservés.

## Changements
