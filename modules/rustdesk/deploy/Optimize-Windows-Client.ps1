# Run on the Windows CONTROLLER, as the same user who runs RustDesk.
# This distributable script contains no private configuration.
# Applies display defaults for new peers only. Saved per-peer overrides win.
# No service restart, credentials, network settings, or active sessions change.
[CmdletBinding()]
param(
    [ValidateSet('Inspect', 'Apply', 'Restore')][string]$Action = 'Inspect',
    [ValidateSet('h265', 'h264', 'auto')][string]$Codec = 'h265'
)
$ErrorActionPreference = 'Stop'
$rdDirectory = Join-Path $env:APPDATA 'RustDesk\config'
if (!(Test-Path -LiteralPath $rdDirectory -PathType Container)) { throw 'Open the installed RustDesk client once before tuning.' }
$rdFile = Join-Path $rdDirectory 'RustDesk_default.toml'
$rdBackup = Join-Path $rdDirectory 'RustDesk_default.atb-backup.json'
$rdUtf8 = New-Object Text.UTF8Encoding($false, $true)
$rdKeys = @('image-quality', 'custom-image-quality', 'custom-fps', 'codec-preference', 'i444')

function Get-Hash([byte[]]$Bytes) {
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($algorithm.ComputeHash($Bytes)).Replace('-', '') } finally { $algorithm.Dispose() }
}
function Read-Defaults {
    if (Test-Path -LiteralPath $rdFile) {
        if ((Get-Item -LiteralPath $rdFile).Length -gt 1048576) { throw 'Unsupported default configuration: file too large.' }
        return ,([IO.File]::ReadAllBytes($rdFile))
    }
    return ,([byte[]]@())
}
function Parse-Defaults([byte[]]$Bytes) {
    $text = $rdUtf8.GetString($Bytes).TrimStart([char]0xFEFF)
    $lines = @($text -split '\r?\n')
    $values = [ordered]@{}; $positions = @{}; $table = $false
    foreach ($i in 0..($lines.Count - 1)) {
        $line = $lines[$i]
        if ($line -match '^\s*(#.*)?$') { continue }
        if ($line -match '^\s*\[options\]\s*(#.*)?$' -and !$table) { $table = $true; continue }
        # Official UserDefaultConfig is one flat [options] string map. Refuse
        # unfamiliar TOML instead of attempting a general TOML rewrite.
        if (!$table -or $line -notmatch '^\s*(?:([A-Za-z0-9_-]+)|"([A-Za-z0-9_-]+)"|''([A-Za-z0-9_-]+)'')\s*=\s*(?:''([^''\r\n]*)''|"((?:[^"\\\r\n]|\\.)*)")\s*(?:#.*)?$') {
            throw 'Unsupported default configuration: edit display settings in RustDesk instead.'
        }
        $key = @($Matches[1], $Matches[2], $Matches[3]) | Where-Object { $_ }
        if ($positions.ContainsKey($key)) { throw 'Unsupported default configuration: duplicate key.' }
        $positions[$key] = $i
        $values[$key] = if ($Matches.ContainsKey(4)) { $Matches[4] } else { $Matches[5] }
    }
    return @{ Lines = $lines; Values = $values; Positions = $positions; HasTable = $table }
}
function Write-Atomic([string]$Destination, [byte[]]$Bytes) {
    $temporary = $Destination + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
    try {
        [IO.File]::WriteAllBytes($temporary, $Bytes)
        if ([IO.File]::Exists($Destination)) { [IO.File]::Replace($temporary, $Destination, [NullString]::Value) }
        else { [IO.File]::Move($temporary, $Destination) }
    } finally { if ([IO.File]::Exists($temporary)) { [IO.File]::Delete($temporary) } }
}
function Show-Result([string]$Result, $Parsed) {
    $safe = [ordered]@{}
    foreach ($key in $rdKeys) { if ($Parsed.Values.Contains($key)) { $safe[$key] = $Parsed.Values[$key] } }
    [ordered]@{ action = $Result; configured = [IO.File]::Exists($rdFile); options = $safe; scope = 'controller-new-peers'; savedPeerOverridesPreserved = $true } | ConvertTo-Json -Depth 4 -Compress
}

if ($Action -eq 'Inspect') { Show-Result 'inspected' (Parse-Defaults (Read-Defaults)); return }
$rdLock = [IO.File]::Open(($rdFile + '.atb-lock'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
try {
    $rdExisted = [IO.File]::Exists($rdFile)
    $rdBytes = Read-Defaults
    $rdParsed = Parse-Defaults $rdBytes
    $rdState = $null
    if ([IO.File]::Exists($rdBackup)) {
        if ((Get-Item -LiteralPath $rdBackup).Length -gt 2097152) { throw 'Invalid tuning backup.' }
        $rdState = [IO.File]::ReadAllText($rdBackup) | ConvertFrom-Json
        if ($rdState.version -ne 1) { throw 'Invalid tuning backup.' }
        if (!$rdExisted -or (Get-Hash $rdBytes) -ne $rdState.appliedHash) { throw 'Display defaults changed after tuning; refusing to overwrite user changes.' }
    }
    if ($Action -eq 'Restore') {
        if (!$rdState) { throw 'No ATB tuning backup exists.' }
        if ($rdState.existed) { Write-Atomic $rdFile ([Convert]::FromBase64String($rdState.original)) }
        else { [IO.File]::Delete($rdFile) }
        [IO.File]::Delete($rdBackup)
        Show-Result 'restored' (Parse-Defaults (Read-Defaults))
        return
    }
    $rdOptions = [ordered]@{ 'image-quality' = 'custom'; 'custom-image-quality' = '40'; 'custom-fps' = '60'; 'codec-preference' = $Codec; 'i444' = 'N' }
    $rdLines = New-Object 'System.Collections.Generic.List[string]'
    $rdLines.AddRange([string[]]$rdParsed.Lines)
    if (!$rdParsed.HasTable) { $rdLines.Add('[options]') }
    foreach ($key in $rdOptions.Keys) {
        $replacement = $key + " = '" + $rdOptions[$key] + "'"
        if ($rdParsed.Positions.ContainsKey($key)) { $rdLines[$rdParsed.Positions[$key]] = $replacement }
        else { $rdLines.Add($replacement) }
    }
    $rdNewBytes = $rdUtf8.GetBytes((($rdLines -join "`r`n").TrimEnd() + "`r`n"))
    $rdPreviousBackup = if ($rdState) { [IO.File]::ReadAllBytes($rdBackup) } else { $null }
    if (!$rdState) { $rdState = [pscustomobject]@{ version = 1; existed = $rdExisted; original = [Convert]::ToBase64String($rdBytes); appliedHash = '' } }
    $rdState.appliedHash = Get-Hash $rdNewBytes
    Write-Atomic $rdBackup ($rdUtf8.GetBytes(($rdState | ConvertTo-Json -Compress)))
    try { Write-Atomic $rdFile $rdNewBytes }
    catch {
        if ($null -ne $rdPreviousBackup) { Write-Atomic $rdBackup $rdPreviousBackup } else { [IO.File]::Delete($rdBackup) }
        throw
    }
    Show-Result 'applied' (Parse-Defaults (Read-Defaults))
} finally { $rdLock.Dispose() }
