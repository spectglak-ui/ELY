; Installeur Windows d'ELY (NSIS 3, Unicode).
; Installation par utilisateur : aucun droit administrateur n'est nécessaire.
; Compilation : makensis -DVERSION=2.1.0 -DAPPDIR=<dossier win-unpacked> -DOUTFILE=<ELY-Setup.exe> installer/windows.nsi

Unicode true
SetCompressor /SOLID lzma
SetCompressorDictSize 64

!ifndef VERSION
  !define VERSION "2.1.0"
!endif
!ifndef APPDIR
  !error "Définir APPDIR (dossier de l'application Windows décompressée)."
!endif
!ifndef OUTFILE
  !define OUTFILE "ELY-Setup-${VERSION}.exe"
!endif
!ifndef ICON
  !define ICON "..\build\ely.ico"
!endif

!define APP_NAME "ELY"
!define PUBLISHER "ELY"
!define UNINST_KEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\ELY"
!define APP_EXE "ELY.exe"

Name "${APP_NAME}"
OutFile "${OUTFILE}"
InstallDir "$LOCALAPPDATA\Programs\ELY"
InstallDirRegKey HKCU "Software\ELY" "InstallDir"
RequestExecutionLevel user
BrandingText "ELY ${VERSION}"
ManifestDPIAware true
ShowInstDetails nevershow
ShowUninstDetails nevershow

VIProductVersion "${VERSION}.0"
VIAddVersionKey /LANG=1036 "ProductName" "ELY"
VIAddVersionKey /LANG=1036 "FileDescription" "Installeur d'ELY"
VIAddVersionKey /LANG=1036 "FileVersion" "${VERSION}"
VIAddVersionKey /LANG=1036 "ProductVersion" "${VERSION}"
VIAddVersionKey /LANG=1036 "LegalCopyright" "ELY"

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "FileFunc.nsh"

!define MUI_ICON "${ICON}"
!define MUI_UNICON "${ICON}"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Bienvenue dans l'installation d'ELY"
!define MUI_WELCOMEPAGE_TEXT "ELY mesure ta machine, te conseille les meilleurs modèles d'IA locaux et fait tourner l'agent Bunny, sans rien envoyer sur Internet.$\r$\n$\r$\nELY s'appuie sur Ollama (gratuit) pour exécuter les modèles. S'il n'est pas installé, ELY te proposera de l'installer au premier lancement.$\r$\n$\r$\nL'installation se fait pour ton compte uniquement : aucun droit administrateur n'est nécessaire."
!define MUI_FINISHPAGE_RUN "$INSTDIR\${APP_EXE}"
!define MUI_FINISHPAGE_RUN_TEXT "Lancer ELY maintenant"

!define MUI_PAGE_CUSTOMFUNCTION_LEAVE DirLeave
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_DIRECTORY
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "French"

; Le programme vit toujours dans un sous-dossier « ELY » : ainsi la désinstallation ne peut jamais
; vider un dossier personnel choisi par erreur (Documents, Bureau…).
Function DirLeave
  StrLen $0 "$INSTDIR"
  IntOp $1 $0 - 3
  StrCpy $2 "$INSTDIR" 3 $1
  ${If} $2 != "ELY"
    StrCpy $INSTDIR "$INSTDIR\ELY"
  ${EndIf}
FunctionEnd

; ELY peut rester ouvert sans fenêtre visible (Bunny sur le bureau) : ses fichiers sont alors verrouillés.
!macro EnsureClosed UN
Function ${UN}EnsureClosed
  ${If} ${FileExists} "$0\${APP_EXE}"
  retry:
    ClearErrors
    FileOpen $9 "$0\${APP_EXE}" a
    ${If} ${Errors}
      MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "ELY est encore ouvert (Bunny est peut-être sur le bureau).$\r$\nFais un clic droit sur Bunny, puis « Quitter ELY », et réessaie." /SD IDCANCEL IDRETRY retry
      Abort
    ${EndIf}
    FileClose $9
  ${EndIf}
FunctionEnd
!macroend
!insertmacro EnsureClosed ""
!insertmacro EnsureClosed "un."

Function un.onInit
  StrCpy $0 "$INSTDIR"
  Call un.EnsureClosed
FunctionEnd

Function .onInit
  ; Mise à jour : on retire d'abord l'ancienne version (réglages et fichiers de l'utilisateur conservés).
  ReadRegStr $0 HKCU "Software\ELY" "InstallDir"
  ${If} $0 != ""
  ${AndIf} ${FileExists} "$0\Uninstall.exe"
    Call EnsureClosed
    ExecWait '"$0\Uninstall.exe" /S _?=$0'
    Delete "$0\Uninstall.exe"
    RMDir "$0"
  ${EndIf}
FunctionEnd

Section "ELY" SecMain
  SectionIn RO
  SetOutPath "$INSTDIR"
  File /r "${APPDIR}\*.*"
  File "/oname=ely.ico" "${ICON}"

  WriteUninstaller "$INSTDIR\Uninstall.exe"

  CreateDirectory "$SMPROGRAMS\ELY"
  CreateShortCut "$SMPROGRAMS\ELY\ELY.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\ely.ico" 0
  CreateShortCut "$SMPROGRAMS\ELY\Désinstaller ELY.lnk" "$INSTDIR\Uninstall.exe"
  CreateShortCut "$DESKTOP\ELY.lnk" "$INSTDIR\${APP_EXE}" "" "$INSTDIR\ely.ico" 0

  WriteRegStr HKCU "Software\ELY" "InstallDir" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayName" "${APP_NAME}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKCU "${UNINST_KEY}" "Publisher" "${PUBLISHER}"
  WriteRegStr HKCU "${UNINST_KEY}" "DisplayIcon" "$INSTDIR\ely.ico"
  WriteRegStr HKCU "${UNINST_KEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${UNINST_KEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${UNINST_KEY}" "QuietUninstallString" '"$INSTDIR\Uninstall.exe" /S'
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoModify" 1
  WriteRegDWORD HKCU "${UNINST_KEY}" "NoRepair" 1
  ${GetSize} "$INSTDIR" "/S=0K" $0 $1 $2
  IntFmt $0 "0x%08X" $0
  WriteRegDWORD HKCU "${UNINST_KEY}" "EstimatedSize" "$0"
SectionEnd

Section "Uninstall"
  ; Seuls les fichiers du programme sont retirés : les réglages (%USERPROFILE%\.ely),
  ; le dossier de travail de Bunny et les modèles d'Ollama restent sur le disque.
  Delete "$SMPROGRAMS\ELY\ELY.lnk"
  Delete "$SMPROGRAMS\ELY\Désinstaller ELY.lnk"
  RMDir "$SMPROGRAMS\ELY"
  Delete "$DESKTOP\ELY.lnk"
  ; Garde-fou : on ne supprime le dossier que s'il contient bien ELY.
  ${If} ${FileExists} "$INSTDIR\${APP_EXE}"
  ${AndIf} ${FileExists} "$INSTDIR\ely.ico"
    RMDir /r "$INSTDIR"
  ${EndIf}
  DeleteRegKey HKCU "${UNINST_KEY}"
  DeleteRegKey HKCU "Software\ELY"
SectionEnd
