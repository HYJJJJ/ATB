# Starts the ATB RustDesk client from its portable package. Windows PowerShell 5.1.
# It never replaces the installed client or stops an existing remote session.
[CmdletBinding()]
param([switch]$CheckOnly, [switch]$ResumeOnly, [string]$PackageDirectory)
$ErrorActionPreference = 'Stop'
if (!$PackageDirectory) { $PackageDirectory = $PSScriptRoot }
$rdManifestPath = Join-Path $PackageDirectory 'P2P-build.json'
$rdRuntime = [IO.Path]::GetFullPath((Join-Path $PackageDirectory 'client'))
$rdExecutable = Join-Path $rdRuntime 'rustdesk.exe'
$rdDll = Join-Path $rdRuntime 'librustdesk.dll'
$rdWindow = [IntPtr]::Zero
if (!$CheckOnly) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class AtbP2PWindow {
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    public static extern IntPtr FindWindow(string className, string title);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr window, out uint processId);
    [DllImport("user32.dll")]
    public static extern bool ShowWindowAsync(IntPtr window, int command);
    [DllImport("user32.dll")]
    public static extern bool SetForegroundWindow(IntPtr window);
}
'@
    $rdWindow = [AtbP2PWindow]::FindWindow('FLUTTER_RUNNER_WIN32_WINDOW', 'RustDesk')
    if ($rdWindow -ne [IntPtr]::Zero) {
        [uint32]$rdWindowProcessId = 0
        [void][AtbP2PWindow]::GetWindowThreadProcessId($rdWindow, [ref]$rdWindowProcessId)
        $rdProcess = Get-Process -Id $rdWindowProcessId
        if ($rdProcess.Path -ne $rdExecutable) {
            throw 'A different RustDesk client is running. Exit its window from the tray, then open ATB RustDesk again. The installed Windows service can stay running.'
        }
    } elseif ($ResumeOnly) {
        exit 3 # No main window: the EXE may safely unpack its payload.
    }
}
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
if ($CheckOnly) {
    [pscustomobject]@{ version = $rdManifest.version; filesVerified = @($rdManifest.files).Count; started = $false } | ConvertTo-Json -Compress
    return
}
$rdResumed = $rdWindow -ne [IntPtr]::Zero
if (!$rdResumed) {
    $rdProcess = Start-Process -FilePath $rdExecutable -ArgumentList '--no-server' -WorkingDirectory $rdRuntime -PassThru
}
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
if ($rdResumed) {
    [void][AtbP2PWindow]::ShowWindowAsync($rdWindow, 1)
    [void][AtbP2PWindow]::SetForegroundWindow($rdWindow)
}
# Native --tray has its own per-session singleton and does not install a service.
Start-Process -FilePath $rdExecutable -ArgumentList '--tray' -WorkingDirectory $rdRuntime | Out-Null
$rdResult = [pscustomobject]@{
    version = $rdManifest.version
    pid = $rdProcess.Id
    filesVerified = @($rdManifest.files).Count
    patchedDllLoaded = $true
    resumed = $rdResumed
    installedClientReplaced = $false
    realP2PVerified = $false
}
$rdResult | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $PackageDirectory 'ATB-P2P-startup.json') -Encoding UTF8
$rdResult | ConvertTo-Json -Compress
