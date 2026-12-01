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
VIProductVersion "1.5.3.2"
VIAddVersionKey /LANG=1033 "ProductName" "ATB RustDesk"
VIAddVersionKey /LANG=1033 "FileDescription" "ATB RustDesk portable client (launcher 2)"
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
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File /oname=Resume-ATB-RustDesk.ps1 "${LAUNCHER_SCRIPT}"
    ; PS 5.1's C# compiler must not resolve the native NSIS System.dll as .NET.
    SetOutPath "$TEMP"
    nsExec::ExecToStack /TIMEOUT=60000 '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\Resume-ATB-RustDesk.ps1" -ResumeOnly -PackageDirectory "$INSTDIR"'
    Pop $0
    Pop $1
    ${If} $0 == 0
      SetErrorLevel 0
      Quit
    ${ElseIf} $0 != 3
      MessageBox MB_ICONINFORMATION|MB_OK "ATB RustDesk could not reopen the running client.$\r$\n$\r$\n$1"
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
