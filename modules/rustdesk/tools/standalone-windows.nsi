Unicode true
!include "LogicLib.nsh"
!include "FileFunc.nsh"

Name "ATB RustDesk"
OutFile "standalone.exe"
RequestExecutionLevel user
SilentInstall silent
SetCompressor /SOLID lzma

Section
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    File "ATB-RustDesk.exe"
    File "RustDesk2.toml"
    File "start-standalone-windows.ps1"
    ${GetParameters} $0
    ClearErrors
    ${GetOptions} $0 "/CHECKONLY" $1
    ${If} ${Errors}
        StrCpy $1 ""
    ${Else}
        StrCpy $1 "-CheckOnly"
    ${EndIf}
    SetOutPath "$TEMP"
    nsExec::ExecToStack '"$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\start-standalone-windows.ps1" $1'
    Pop $0
    Pop $1
    ${If} $0 != 0
        MessageBox MB_ICONSTOP|MB_OK "Could not start ATB RustDesk.$\r$\n$1" /SD IDOK
        SetErrorLevel 1
    ${EndIf}
SectionEnd
