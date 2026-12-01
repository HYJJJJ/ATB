# Starts the ATB RustDesk client from its portable package. Windows PowerShell 5.1.
# It never replaces the installed client or stops an existing remote session.
[CmdletBinding()]
param([switch]$CheckOnly)
$ErrorActionPreference = 'Stop'
$rdManifestPath = Join-Path $PSScriptRoot 'P2P-build.json'
$rdRuntime = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'client'))
$rdManifest = [IO.File]::ReadAllText($rdManifestPath) | ConvertFrom-Json
function Get-FileSha256([string]$Path) {
    $rdHash = [Security.Cryptography.SHA256]::Create()
    $rdStream = [IO.File]::OpenRead($Path)
    try { return [BitConverter]::ToString($rdHash.ComputeHash($rdStream)).Replace('-', '') }
    finally { $rdStream.Dispose(); $rdHash.Dispose() }
}
if ($rdManifest.version -ne '1.5.3-atb.p2p1' -or !$rdManifest.files) {
    throw 'Unsupported ATB RustDesk package manifest.'
}
foreach ($rdEntry in $rdManifest.files) {
    $rdPath = [IO.Path]::GetFullPath((Join-Path $rdRuntime $rdEntry.path))
    if (!$rdPath.StartsWith($rdRuntime + [IO.Path]::DirectorySeparatorChar, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'Invalid package file path.'
    }
    if (!(Test-Path -LiteralPath $rdPath -PathType Leaf) -or
        (Get-FileSha256 $rdPath) -ne $rdEntry.sha256) {
        throw ('Package file is missing or changed: ' + $rdEntry.path)
    }
}
$rdExecutable = Join-Path $rdRuntime 'rustdesk.exe'
$rdDll = Join-Path $rdRuntime 'librustdesk.dll'
if ($CheckOnly) {
    [pscustomobject]@{ version = $rdManifest.version; filesVerified = @($rdManifest.files).Count; started = $false } | ConvertTo-Json -Compress
    return
}
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AtbP2PWindow {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string className, string title);
}
'@
if ([AtbP2PWindow]::FindWindow('FLUTTER_RUNNER_WIN32_WINDOW', 'RustDesk') -ne [IntPtr]::Zero) {
    throw 'An existing RustDesk window is running. On the controlling computer, exit it from the tray, then run this launcher again. The installed Windows service can stay running.'
}
$rdProcess = Start-Process -FilePath $rdExecutable -ArgumentList '--no-server' -WorkingDirectory $rdRuntime -PassThru
$rdLoaded = $false
$rdDeadline = [DateTime]::UtcNow.AddSeconds(15)
while ([DateTime]::UtcNow -lt $rdDeadline) {
    $rdProcess.Refresh()
    if ($rdProcess.HasExited) {
        throw ('ATB RustDesk exited before verification. Exit code: ' + $rdProcess.ExitCode)
    }
    try {
        $rdLoaded = @($rdProcess.Modules | Where-Object { $_.FileName -eq $rdDll }).Count -gt 0
    } catch { $rdLoaded = $false }
    if ($rdLoaded) { break }
    Start-Sleep -Milliseconds 250
}
if (!$rdLoaded) { throw 'Could not verify the ATB RustDesk DLL in the new process.' }
$rdResult = [pscustomobject]@{
    version = $rdManifest.version
    pid = $rdProcess.Id
    filesVerified = @($rdManifest.files).Count
    patchedDllLoaded = $true
    installedClientReplaced = $false
    realP2PVerified = $false
}
$rdResult | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $PSScriptRoot 'ATB-P2P-startup.json') -Encoding UTF8
$rdResult | ConvertTo-Json -Compress
