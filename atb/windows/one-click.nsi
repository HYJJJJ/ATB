Unicode true
!include "LogicLib.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"

Name "ATB RustDesk"
OutFile "${OUTPUT_EXE}"
Icon "${CLIENT_ICON}"
RequestExecutionLevel user
SilentInstall silent
AutoCloseWindow true
SetCompressor /SOLID lzma
InstallDir "$LOCALAPPDATA\ATB\RustDesk\${CLIENT_VERSION}"
VIProductVersion "1.5.3.1"
VIAddVersionKey /LANG=1033 "ProductName" "ATB RustDesk"
VIAddVersionKey /LANG=1033 "FileDescription" "ATB RustDesk one-click portable client"
VIAddVersionKey /LANG=1033 "FileVersion" "${CLIENT_VERSION}"
VIAddVersionKey /LANG=1033 "LegalCopyright" "RustDesk contributors; ATB packaging, AGPL-3.0"

Var CheckOnly

Function .onInit
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP|MB_OK "ATB RustDesk requires 64-bit Windows."
    SetErrorLevel 1
    Quit
  ${EndIf}
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/CHECKONLY" $1
  ${IfNot} ${Errors}
    StrCpy $CheckOnly "-CheckOnly"
  ${Else}
    System::Call 'user32::FindWindowW(w "FLUTTER_RUNNER_WIN32_WINDOW", w "RustDesk") p.r0'
    ${If} $0 != 0
      MessageBox MB_ICONINFORMATION|MB_OK "RustDesk is already running. Exit its window from the tray on the controlling computer, then open ATB RustDesk again. The installed Windows service can stay running."
      SetErrorLevel 1
      Quit
    ${EndIf}
  ${EndIf}
FunctionEnd

Section
  SetOutPath "$INSTDIR"
  ClearErrors
  File /r "${PACKAGE_DIR}\*"
  ${If} ${Errors}
    MessageBox MB_ICONSTOP|MB_OK "Could not unpack ATB RustDesk. Check available disk space and folder permissions."
    SetErrorLevel 1
    Quit
  ${EndIf}
  nsExec::ExecToStack /TIMEOUT=60000 '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\Start-ATB-RustDesk.ps1" $CheckOnly'
  Pop $0
  Pop $1
  ${If} $0 != 0
    MessageBox MB_ICONSTOP|MB_OK "ATB RustDesk could not start.$\r$\n$\r$\n$1"
    SetErrorLevel 1
    Quit
  ${EndIf}
  SetErrorLevel 0
SectionEnd
