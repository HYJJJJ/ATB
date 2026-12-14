param([switch]$CheckOnly)

$ErrorActionPreference = 'Stop'
$client = Join-Path $PSScriptRoot 'ATB-RustDesk.exe'
if ($CheckOnly) {
    $checkDirectory = Join-Path $PSScriptRoot 'verification'
    $check = Start-Process -FilePath $client -ArgumentList "/CHECKONLY /D=$checkDirectory" -WindowStyle Hidden -Wait -PassThru
    if ($check.ExitCode) { exit $check.ExitCode }
    $manifest = Get-Content -Raw -LiteralPath (Join-Path $checkDirectory 'P2P-build.json') | ConvertFrom-Json
    if ($manifest.features -notcontains 'atb-udp-only') { throw 'RustDesk package is missing UDP-only.' }
    exit 0
}

$directory = Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'RustDesk\config'
$target = Join-Path $directory 'RustDesk2.toml'
if (!(Test-Path -LiteralPath $target)) {
    New-Item -ItemType Directory -Force -Path $directory | Out-Null
    $temporary = Join-Path $directory ("ATB-" + [Guid]::NewGuid() + ".tmp")
    try {
        [IO.File]::Copy((Join-Path $PSScriptRoot 'RustDesk2.toml'), $temporary)
        try {
            [IO.File]::Move($temporary, $target)
        } catch [IO.IOException] {
            if (!(Test-Path -LiteralPath $target -PathType Leaf)) { throw }
        }
    } finally {
        if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary -Force }
    }
}

$launch = Start-Process -FilePath $client -Wait -PassThru
exit $launch.ExitCode
