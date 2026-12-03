# Run as the Windows user controlling the remote device, with its RustDesk UI exited.
# Does not stop services/sessions, change credentials, or force direct-only access.
[CmdletBinding()]
param([ValidateSet('Inspect', 'Apply', 'Restore')][string]$Action = 'Inspect')
$ErrorActionPreference = 'Stop'
$rdDirectory = Join-Path $env:APPDATA 'RustDesk\config'
if (!(Test-Path -LiteralPath $rdDirectory -PathType Container)) { throw 'Open RustDesk once before configuring UDP P2P.' }
$rdFile = Join-Path $rdDirectory 'RustDesk_local.toml'
$rdBackup = Join-Path $rdDirectory 'RustDesk_local.atb-udp-backup.json'
$rdEncoding = New-Object Text.UTF8Encoding($false, $true)
$rdKeys = @('enable-udp-punch', 'enable-ipv6-punch')
function Read-Local {
    if (![IO.File]::Exists($rdFile)) { return ,([byte[]]@()) }
    if ((Get-Item -LiteralPath $rdFile).Length -gt 1048576) { throw 'Unsupported local configuration size.' }
    return ,([IO.File]::ReadAllBytes($rdFile))
}
function Hash([byte[]]$Bytes) {
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($algorithm.ComputeHash($Bytes)).Replace('-', '') } finally { $algorithm.Dispose() }
}
function Parse-Local([byte[]]$Bytes) {
    $lines = @($rdEncoding.GetString($Bytes).TrimStart([char]0xFEFF) -split '\r?\n')
    $table = ''; $start = -1; $end = $lines.Count; $positions = @{}; $values = @{}
    for ($i = 0; $i -lt $lines.Count; $i++) {
        $line = $lines[$i]
        # Refuse multiline TOML strings: a line that resembles [options] inside one
        # must never be mistaken for a real table. Official local settings use none.
        if ($line.Contains('"""') -or $line.Contains("'''")) { throw 'Unsupported multiline TOML; use RustDesk settings.' }
        if ($table -eq '' -and $line -match '^\s*(?:options|"options"|''options'')\s*=') { throw 'Unsupported inline options table.' }
        if ($line -match '^\s*\[([A-Za-z0-9_.-]+)\]\s*(#.*)?$') {
            if ($table -eq 'options') { $end = $i }
            $table = $Matches[1]
            if ($table -eq 'options') {
                if ($start -ge 0) { throw 'Duplicate options table.' }
                $start = $i
            }
            continue
        }
        if ($line -match '^\s*\[') { throw 'Unsupported TOML table header.' }
        if ($table -ne 'options') { continue }
        if ($line -match '^\s*(?:([A-Za-z0-9_-]+)|"([A-Za-z0-9_-]+)"|''([A-Za-z0-9_-]+)'')\s*=') {
            $key = @($Matches[1], $Matches[2], $Matches[3]) | Where-Object { $_ }
            if ($key -in $rdKeys) {
                if ($positions.ContainsKey($key)) { throw 'Duplicate P2P setting.' }
                if ($line -notmatch '=\s*[''"]([YN]?)[''"]\s*(#.*)?$') { throw 'Unsupported P2P setting.' }
                $positions[$key] = $i; $values[$key] = $Matches[1]
            }
        }
    }
    return @{ Lines = $lines; Start = $start; End = $end; Positions = $positions; Values = $values }
}
function Write-Atomic([string]$Destination, [byte[]]$Bytes) {
    $temp = $Destination + '.' + [Guid]::NewGuid().ToString('N') + '.tmp'
    try {
        [IO.File]::WriteAllBytes($temp, $Bytes)
        if ([IO.File]::Exists($Destination)) { [IO.File]::Replace($temp, $Destination, [NullString]::Value) }
        else { [IO.File]::Move($temp, $Destination) }
    } finally { if ([IO.File]::Exists($temp)) { [IO.File]::Delete($temp) } }
}
function Show-Result([string]$Result, $Parsed) {
    @{ action = $Result; options = $Parsed.Values; scope = 'controller-local'; relayFallbackPreserved = $true; realP2PVerified = $false } | ConvertTo-Json -Compress
}
if ($Action -eq 'Inspect') { Show-Result 'inspected' (Parse-Local (Read-Local)); return }
$rdSession = [Diagnostics.Process]::GetCurrentProcess().SessionId
if (@(Get-Process -Name RustDesk -ErrorAction SilentlyContinue | Where-Object { $_.SessionId -eq $rdSession }).Count) {
    throw 'Exit RustDesk from its tray menu first. ATB will not interrupt an active session.'
}
$rdLock = [IO.File]::Open(($rdFile + '.atb-udp-lock'), [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
try {
    $rdExisted = [IO.File]::Exists($rdFile); $rdBytes = Read-Local; $rdParsed = Parse-Local $rdBytes; $rdState = $null
    if ([IO.File]::Exists($rdBackup)) {
        if ((Get-Item -LiteralPath $rdBackup).Length -gt 2097152) { throw 'Invalid P2P backup.' }
        $rdState = [IO.File]::ReadAllText($rdBackup) | ConvertFrom-Json
        if ($rdState.version -ne 1 -or !$rdExisted -or (Hash $rdBytes) -ne $rdState.appliedHash) { throw 'Local settings changed; refusing to overwrite later edits.' }
    }
    if ($Action -eq 'Restore') {
        if (!$rdState) { throw 'No ATB P2P backup exists.' }
        if ($rdState.existed) { Write-Atomic $rdFile ([Convert]::FromBase64String($rdState.original)) }
        else { [IO.File]::Delete($rdFile) }
        [IO.File]::Delete($rdBackup)
        Show-Result 'restored' (Parse-Local (Read-Local)); return
    }
    $rdLines = New-Object 'System.Collections.Generic.List[string]'
    $rdLines.AddRange([string[]]$rdParsed.Lines)
    if ($rdParsed.Start -lt 0) { $rdLines.Add('[options]'); $rdParsed.End = $rdLines.Count }
    $rdAdded = 0
    foreach ($key in $rdKeys) {
        $line = $key + " = 'Y'"
        if ($rdParsed.Positions.ContainsKey($key)) { $rdLines[$rdParsed.Positions[$key]] = $line }
        else { $rdLines.Insert($rdParsed.End + $rdAdded, $line); $rdAdded++ }
    }
    $rdNewBytes = $rdEncoding.GetBytes((($rdLines -join "`r`n").TrimEnd() + "`r`n"))
    $rdOldBackup = if ($rdState) { [IO.File]::ReadAllBytes($rdBackup) } else { $null }
    if (!$rdState) { $rdState = [pscustomobject]@{ version = 1; existed = $rdExisted; original = [Convert]::ToBase64String($rdBytes); appliedHash = '' } }
    $rdState.appliedHash = Hash $rdNewBytes
    Write-Atomic $rdBackup ($rdEncoding.GetBytes(($rdState | ConvertTo-Json -Compress)))
    try { Write-Atomic $rdFile $rdNewBytes }
    catch { if ($null -ne $rdOldBackup) { Write-Atomic $rdBackup $rdOldBackup } else { [IO.File]::Delete($rdBackup) }; throw }
    Show-Result 'applied' (Parse-Local (Read-Local))
} finally { $rdLock.Dispose() }
