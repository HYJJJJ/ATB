param([ValidateRange(0,180)][int]$ObserveSeconds=0,[string]$OutputPath,[string]$ClientDirectory)
$ErrorActionPreference='Stop'
$r=[ordered]@{schema=1;time=(Get-Date -Format o);readOnly=$true;machineRole='run-on-controller';versions=@();options=@();events=@();errors=@()}
if($ObserveSeconds){Start-Sleep -Seconds $ObserveSeconds}
$root=Join-Path $env:APPDATA 'RustDesk'
function Read-Sha256([string]$Path) {
 $h=[Security.Cryptography.SHA256]::Create();$s=[IO.File]::OpenRead($Path)
 try { return [BitConverter]::ToString($h.ComputeHash($s)).Replace('-','').ToLowerInvariant() }
 finally { $s.Dispose();$h.Dispose() }
}
if (!$ClientDirectory) {
 $portable=Join-Path $PSScriptRoot 'client'
 $ClientDirectory=if(Test-Path -LiteralPath $portable -PathType Container){$portable}else{Join-Path $env:ProgramFiles 'RustDesk'}
}
$r.clientScope=if($ClientDirectory-eq(Join-Path $env:ProgramFiles 'RustDesk')){'installed'}else{'selected-directory'}
foreach($name in @('rustdesk.exe','librustdesk.dll')){
 $p=Join-Path $ClientDirectory $name
 if(Test-Path -LiteralPath $p){$f=Get-Item -LiteralPath $p;$r.versions+=@{file=$name;version=$f.VersionInfo.FileVersion;sha256=(Read-Sha256 $p)}}
}
$allowed='enable-udp-punch|enable-ipv6-punch|enable-tcp-punch|force-always-relay|enable-webrtc|relay-fallback-delay|nat_type'
foreach($name in @('RustDesk2.toml','RustDesk_local.toml')){
 $p=Join-Path $root ('config\'+$name)
 if(!(Test-Path -LiteralPath $p)){continue}
 foreach($line in Get-Content -LiteralPath $p){
  if($line -match ('^\s*('+$allowed+')\s*=\s*[\x22\x27]?(?<v>[YN0123])[\x22\x27]?\s*$')){$r.options+=@{file=$name;name=$Matches[1];value=$Matches.v}}
  if($line -match '^\s*\[proxy\]\s*$'){$r.options+=@{file=$name;name='proxy-section-present';value=$true}}
 }
}
$patterns=[ordered]@{
 udpNat='UDP NAT test.*finished';udpNatStopped='UDP NAT test received stop signal';
 udpPunched='UDP.*Hole Punched';tcpPunched='TCP.*Hole Punched';
 peerRequestedRelay='relay requested from peer';udpPeerData='UDP punch confirmed by';
 udpProbeAck='UDP punch confirmed in';udpProbeTimeout='UDP punch is timed out';
 kcpFailed='Failed to connect KCP|Stop listening.*KCP';kcpStopped='KCP io loop received stop signal';
 udpConnected='used to establish (UDP|IPv6) connection';relayConnected='used to establish (Relay|WebSocket) connection';
 tcpConnected='used to establish TCP connection';natClass='nat_type:|NAT type:|tested nat type';
 directFailed='Nothing connected to the hole|None of .*punch|No direct transport';
}
try{
 $cutoff=(Get-Date).AddHours(-4)
 $logs=@(Get-ChildItem -LiteralPath (Join-Path $root 'log') -Filter '*.log' -File -Recurse -ErrorAction SilentlyContinue|Sort-Object LastWriteTime -Descending|Select-Object -First 12)
 foreach($f in $logs){foreach($line in Get-Content -LiteralPath $f.FullName -Tail 18000){
  if($line -notmatch '^\[(?<date>\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2})(?<fraction>\.\d+)?') {continue}
  $stamp=$Matches.date+$Matches.fraction
  if([datetime]::Parse($Matches.date)-lt $cutoff){continue}
  foreach($kind in $patterns.Keys){if($line -match $patterns[$kind]){
   $e=[ordered]@{time=$stamp;kind=$kind}
   if($line -match '(?<n>\d+(?:\.\d+)?)\s*(?<unit>ms|s|µs|us)\b'){$e.elapsedMs=[math]::Round([double]$Matches.n*$(switch($Matches.unit){'s'{1000};'ms'{1};default{0.001}}),3)}
   if($line -match '(?i)success=(true|false)'){$e.success=$Matches[1]-eq'true'}
   if($line -match '(?i)(SYMMETRIC|ASYMMETRIC|UNKNOWN_NAT)'){$e.nat=$Matches[1]}
   if($line -match 'confirmed by (\d+) bytes'){$e.peerBytes=[int]$Matches[1]}
   if($line -match '(\d+) probes sent'){$e.probesSent=[int]$Matches[1]}
   if($line -match '(\d+) probes received'){$e.probesReceived=[int]$Matches[1]}
   $e.deadlineElapsed=[bool]($line -match 'deadline has elapsed')
   $r.events+=$e;break
  }}
 }}
 $r.events=@($r.events|Sort-Object -Property {[datetime]$_.time}|Select-Object -Last 160)
}catch{$r.errors+=$_.Exception.GetType().Name}
$r.environment=[ordered]@{proxyProcessRunning=[bool](Get-Process -Name 'clash*','mihomo*' -ErrorAction SilentlyContinue);tailscaleProcessRunning=[bool](Get-Process -Name 'tailscale*' -ErrorAction SilentlyContinue);defaultRoutes=@()}
try{
 foreach($route in Get-NetRoute -ErrorAction Stop|Where-Object{$_.DestinationPrefix -in @('0.0.0.0/0','::/0')}){
  $adapter=Get-NetAdapter -InterfaceIndex $route.InterfaceIndex -ErrorAction SilentlyContinue
  $r.environment.defaultRoutes+=@{family=if($route.DestinationPrefix-eq'::/0'){'IPv6'}else{'IPv4'};hardware=[bool]$adapter.HardwareInterface;tunnelProduct=[bool]($adapter.InterfaceDescription-match'(?i)TUN|TAP|Tailscale|Clash|Wintun');metric=$route.RouteMetric}
 }
}catch{$r.errors+=$_.Exception.GetType().Name}
$r.network=@()
try{
 $ids=@(Get-Process RustDesk -ErrorAction SilentlyContinue|Select-Object -ExpandProperty Id)
 foreach($g in @(Get-NetTCPConnection -State Established -ErrorAction SilentlyContinue|Where-Object{$_.OwningProcess -in $ids -and $_.RemotePort -in @(62739,53108)}|Group-Object RemotePort)){$r.network+=@{role=if($g.Name-eq'53108'){'relay'}else{'rendezvous'};connections=$g.Count}}
}catch{$r.errors+=$_.Exception.GetType().Name}
if(!$OutputPath){$OutputPath=Join-Path ([Environment]::GetFolderPath('Desktop')) 'ATB-RustDesk-P2P-report.json'}
[IO.File]::WriteAllText([IO.Path]::GetFullPath($OutputPath),($r|ConvertTo-Json -Depth 8),[Text.UTF8Encoding]::new($false))
Write-Output ('Read-only report saved: '+[IO.Path]::GetFullPath($OutputPath))
Write-Output ('Events: '+$r.events.Count+'; errors: '+$r.errors.Count)
