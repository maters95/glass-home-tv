# Glass Home behaviour report: what the photo frame and the TV app did, merged by time.
#
#   .\tools\behaviour-report.ps1                 # last 7 days
#   .\tools\behaviour-report.ps1 -Days 14 -OutDir C:\temp
#
# Sources:
#   - the frame's event log, pulled over adb (USB debugging on, frame plugged in):
#       /sdcard/Android/data/au.glasshome.framesync/files/events*.log
#   - the TV's event log, fetched from the Glass Home service with the sync key:
#       GET http://<tv>:8090/sync/log   (key: app/service/sync-key.txt)
#   - SmartThings device history, if %USERPROFILE%\.glass-home-secrets\smartthings-token.txt works
#     (Samsung often returns no history for personal tokens; the report says so).
# Writes behaviour-timeline-<date>.txt (every event, merged) next to the summary it prints.
param(
  [int]$Days = 7,
  [string]$TvIp = '192.168.0.122',
  [string]$FrameSerial = '192.168.0.139:5555',
  [string]$OutDir = (Join-Path $PSScriptRoot 'reports')
)
$ErrorActionPreference = 'Continue'
$root = Split-Path -Parent $PSScriptRoot
$adb = @(
  'C:\platform-tools\adb.exe',
  (Join-Path $env:USERPROFILE 'glass-home-tools\platform-tools\adb.exe')
) | Where-Object { Test-Path $_ } | Select-Object -First 1
$since = (Get-Date).AddDays(-$Days)
New-Item -ItemType Directory -Force $OutDir | Out-Null
$events = New-Object System.Collections.Generic.List[object]
function Add-Ev($time, $src, $type, $detail) { $events.Add([pscustomobject]@{ time = $time; src = $src; type = $type; detail = $detail }) }
function KV($s) { $h = @{}; foreach ($m in [regex]::Matches([string]$s, '(\w+)=(\S+)')) { $h[$m.Groups[1].Value] = $m.Groups[2].Value }; $h }

# ---- frame ----
$frameOk = $false
$tmp = Join-Path $env:TEMP ('gh-frame-log-' + [guid]::NewGuid().ToString('n'))
New-Item -ItemType Directory -Force $tmp | Out-Null
if ($adb) {
  if ($FrameSerial -match ':') { & $adb connect $FrameSerial 2>&1 | Out-Null }
  & $adb -s $FrameSerial pull /sdcard/Android/data/au.glasshome.framesync/files/ $tmp 2>&1 | Out-Null
  $files = Get-ChildItem $tmp -Recurse -Filter 'events*.log' -ErrorAction SilentlyContinue | Sort-Object { if ($_.Name -match 'events\.(\d)\.log') { -[int]$Matches[1] } else { 0 } }
  foreach ($f in $files) {
    foreach ($line in (Get-Content $f.FullName -Encoding UTF8)) {
      $p = $line -split "`t", 4
      if ($p.Count -lt 3) { continue }
      try { $t = [DateTimeOffset]::ParseExact($p[0], "yyyy-MM-dd'T'HH:mm:ss.fffzzz", $null).LocalDateTime } catch { try { $t = [datetime]::Parse(($p[0] -replace '(\+|-)(\d\d)(\d\d)$', '$1$2:$3')) } catch { continue } }
      if ($t -ge $since) { Add-Ev $t 'frame' $p[2] ($(if ($p.Count -gt 3) { $p[3] } else { '' })); $frameOk = $true }
    }
  }
}
Remove-Item -Recurse -Force $tmp -ErrorAction SilentlyContinue

# ---- TV ----
$tvOk = $false
$keyFile = Join-Path $root 'app\service\sync-key.txt'
if (Test-Path $keyFile) {
  $key = (Get-Content $keyFile -Raw).Trim()
  try {
    $r = Invoke-WebRequest "http://${TvIp}:8090/sync/log" -Headers @{ 'X-GH-Sync' = $key } -UseBasicParsing -TimeoutSec 15
    $text = [Text.Encoding]::UTF8.GetString($r.RawContentStream.ToArray())
    foreach ($line in ($text -split "`n")) {
      if (-not $line.Trim()) { continue }
      try { $o = $line | ConvertFrom-Json } catch { continue }
      $t = ([DateTimeOffset]::Parse($o.t)).LocalDateTime
      if ($t -lt $since) { continue }
      $d = ($o.PSObject.Properties | Where-Object { $_.Name -notin 't', 'type' } | ForEach-Object { "$($_.Name)=$($_.Value)" }) -join ' '
      Add-Ev $t 'tv' $o.type $d; $tvOk = $true
    }
  } catch { Write-Host "TV log: not reachable ($($_.Exception.Message)). Is the TV on and Glass Home's service running?" }
}

# ---- SmartThings (optional) ----
$stNote = 'not checked (no token file)'
$tokFile = Join-Path $env:USERPROFILE '.glass-home-secrets\smartthings-token.txt'
if (Test-Path $tokFile) {
  try {
    $h = @{ Authorization = 'Bearer ' + (Get-Content $tokFile -Raw).Trim() }
    $loc = (Invoke-RestMethod 'https://api.smartthings.com/v1/locations' -Headers $h -TimeoutSec 15).items[0].locationId
    $hist = Invoke-RestMethod "https://api.smartthings.com/v1/history/devices?locationId=$loc&deviceId=4fb64cd4-3316-c61b-d133-e8c443e9c528&limit=200" -Headers $h -TimeoutSec 20
    $n = 0
    foreach ($e in $hist.items) { $t = [DateTimeOffset]::FromUnixTimeMilliseconds([int64]$e.time).LocalDateTime; if ($t -ge $since) { Add-Ev $t 'smartthings' "$($e.capability).$($e.attribute)" ($e.value | ConvertTo-Json -Compress); $n++ } }
    $stNote = if ($n) { "$n events" } else { 'token works, but SmartThings returned no history' }
  } catch { $stNote = "token present but SmartThings refused it ($($_.Exception.Message))" }
}

$all = $events | Sort-Object time
$stamp = Get-Date -Format 'yyyyMMdd-HHmm'
$timeline = Join-Path $OutDir "behaviour-timeline-$stamp.txt"
$all | ForEach-Object { '{0:yyyy-MM-dd HH:mm:ss}  {1,-11} {2,-20} {3}' -f $_.time, $_.src, $_.type, $_.detail } | Set-Content $timeline -Encoding UTF8

# ---- summary ----
$frame = @($all | Where-Object src -eq 'frame'); $tv = @($all | Where-Object src -eq 'tv')
"Glass Home behaviour report, last $Days days ({0:dd MMM HH:mm} to now)" -f $since
"  frame log: $(if ($frameOk) { "$($frame.Count) events" } else { 'not available (frame ADB unreachable, or no log yet)' })"
"  TV log:    $(if ($tvOk) { "$($tv.Count) events" } else { 'not available' })"
"  SmartThings: $stNote"
''
'Power-ons (seen by the frame)'
$on = @($frame | Where-Object type -eq 'tv-on'); $sil = @($frame | Where-Object type -eq 'tv-silent-ignored')
"  TV came on: $($on.Count)    short silences ignored (not power-ons): $($sil.Count)"
$settled = @($frame | Where-Object type -eq 'gh-settled')
if ($settled) {
  $vis = $settled | ForEach-Object { [int](KV $_.detail)['visible_at_s'] }
  $by = $settled | ForEach-Object { [int](KV $_.detail)['launches'] }
  "  Glass Home on screen after power-on: $($settled.Count) times; visible at {0}-{1} s (median {2} s); frame launches per power-on: {3}" -f ($vis | Measure-Object -Minimum).Minimum, ($vis | Measure-Object -Maximum).Maximum, ($vis | Sort-Object)[[int][math]::Floor($vis.Count / 2)], (($by | Group-Object | Sort-Object Name | ForEach-Object { "$($_.Name)x$($_.Count)" }) -join ' ')
}
$bo = @($frame | Where-Object type -eq 'backoff')
"  Frame backed off: $($bo.Count)" + $(if ($bo) { '  (' + (($bo | ForEach-Object { (KV $_.detail)['reason'] } | Group-Object | ForEach-Object { "$($_.Name): $($_.Count)" }) -join ', ') + ')' })
$to = @($frame | Where-Object type -eq 'boot-timeout'); if ($to) { "  Power-ons where Glass Home never settled: $($to.Count)" }
''
'Suspected unwanted Glass Home opens'
$userActs = @($tv | Where-Object { $_.type -in 'app-launch', 'app-input', 'remote-activity' })
$launches = @($frame | Where-Object type -eq 'launch')
$flag = foreach ($l in $launches) { $near = $userActs | Where-Object { $_.time -le $l.time -and ($l.time - $_.time).TotalSeconds -le 30 } | Select-Object -Last 1; if ($near) { "  {0:dd MMM HH:mm:ss} frame launch {1}s after {2} {3}" -f $l.time, [math]::Round(($l.time - $near.time).TotalSeconds), $near.type, $near.detail } }
# Glass Home coming to the front with no frame launch near it: the SmartThings rule, the user, or something else
$unexplained = foreach ($v in @($tv | Where-Object { $_.type -in 'app-visible', 'app-start' })) {
  $l = $launches | Where-Object { [math]::Abs(($v.time - $_.time).TotalSeconds) -le 20 }
  $a = $userActs | Where-Object { $_.time -le $v.time -and ($v.time - $_.time).TotalSeconds -le 120 } | Select-Object -Last 1
  $o = $on | Where-Object { $_.time -le $v.time -and ($v.time - $_.time).TotalSeconds -le 180 }
  if (-not $l -and -not $o -and $a) { "  {0:dd MMM HH:mm:ss} Glass Home came to the front {1}s after the user's {2} ({3}), not at power-on and not launched by the frame" -f $v.time, [math]::Round(($v.time - $a.time).TotalSeconds), $a.type, $a.detail }
}
if ($flag -or $unexplained) { $flag; $unexplained } else { '  none found' }
# Opened at power-on through the TV's remote-launch channel without the frame launching it:
# the SmartThings "Open Glass Home when TV turns on" rule (or another phone/remote app).
$notFrame = foreach ($o in $on) {
  $st = $tv | Where-Object { $_.type -eq 'app-start' -and $_.detail -match 'litewebappservice' -and $_.time -ge $o.time.AddSeconds(-30) -and ($_.time - $o.time).TotalSeconds -le 180 } | Select-Object -First 1
  $fl = $launches | Where-Object { $st -and [math]::Abs(($st.time - $_.time).TotalSeconds) -le 20 }
  if ($st -and -not $fl) { '  {0:dd MMM HH:mm:ss} Glass Home opened {1}s after power-on by something other than the frame (SmartThings rule?)' -f $st.time, [math]::Round(($st.time - $o.time).TotalSeconds) }
}
"Glass Home opened at power-on by something other than the frame: $(@($notFrame).Count)"
$notFrame
''
'Photos'
$sl = @($frame | Where-Object type -eq 'slides'); $sc = ($sl | ForEach-Object { [int](KV $_.detail)['count'] } | Measure-Object -Sum).Sum; $su = ($sl | ForEach-Object { [int](KV $_.detail)['unmatched'] } | Measure-Object -Sum).Sum; $st = ($sl | ForEach-Object { [int](KV $_.detail)['tiebreaks'] } | Measure-Object -Sum).Sum
if ($sc) { "  Frame slides: $sc, matched {0:P1}, unmatched $su, decided by Frameo order $st" -f (($sc - $su) / $sc) } else { '  no slide summaries yet (written every 30 min)' }
$sm = @($tv | Where-Object type -eq 'summary')
if ($sm) {
  $fol = ($sm | ForEach-Object { [int](KV $_.detail)['followed'] } | Measure-Object -Sum).Sum
  $mx = ($sm | ForEach-Object { [int](KV $_.detail)['followLagMaxMs'] } | Measure-Object -Maximum).Maximum
  $fr = ($sm | ForEach-Object { [int](KV $_.detail)['shownFrame'] } | Measure-Object -Sum).Sum; $rn = ($sm | ForEach-Object { [int](KV $_.detail)['shownRandom'] } | Measure-Object -Sum).Sum
  "  TV followed the frame $fol times; worst lag $mx ms; slow (>2 s): $(@($tv | Where-Object type -eq 'tick-follow-slow').Count); ignored stale ticks: $(@($tv | Where-Object type -eq 'tick-ignored').Count)"
  "  Photos shown on the TV: following the frame $fr, random (frame quiet or Glass Home just opened) $rn"
}
$sp = @($tv | Where-Object type -eq 'app-start-photo'); if ($sp) { "  Glass Home opened on: " + (($sp | ForEach-Object { (KV $_.detail)['source'] } | Group-Object | ForEach-Object { "$($_.Name) photo $($_.Count)x" }) -join ', ') }
''
'Errors'
$err = @($all | Where-Object { $_.type -in 'error', 'app-js-error', 'service-note' })
if ($err) { $err | Select-Object -Last 15 | ForEach-Object { '  {0:dd MMM HH:mm:ss} {1} {2}: {3}' -f $_.time, $_.src, $_.type, $_.detail } } else { '  none' }
''
'Gaps (frame heartbeats every 30 min; a gap means the frame or its app was off)'
$beats = @($frame | Where-Object { $_.type -in 'heartbeat', 'service-start' } | Sort-Object time)
$gaps = for ($i = 1; $i -lt $beats.Count; $i++) { $g = ($beats[$i].time - $beats[$i - 1].time).TotalMinutes; if ($g -gt 45) { '  {0:dd MMM HH:mm} to {1:dd MMM HH:mm} ({2:N0} min)' -f $beats[$i - 1].time, $beats[$i].time, $g } }
if ($gaps) { $gaps } else { '  none' }
$restarts = @($frame | Where-Object type -eq 'service-start'); "  frame app starts: $($restarts.Count)   TV service starts: $(@($tv | Where-Object type -eq 'service-start').Count)   TV app cold starts: $(@($tv | Where-Object type -eq 'app-start').Count)"
''
"Full timeline: $timeline"
