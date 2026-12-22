# Builds and signs dist\GlassHome.wgt with your Samsung certificate profile (Windows version of build.sh).
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'tizen-env.ps1')
if (-not (Get-Command tizen -ErrorAction SilentlyContinue)) { throw 'The Tizen CLI is not installed; see docs/INSTALL-WINDOWS.md.' }

# The key the app and its service share is made per checkout, never committed.
$keyFile = Join-Path $root 'app\js\local-key.js'
if (-not (Test-Path $keyFile)) {
  $bytes = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $key = [Convert]::ToBase64String($bytes).Replace('+', '-').Replace('/', '_').TrimEnd('=')
  $js = "// Glass Home - shared secret between this app and its own photo service.`n" +
        "// Generated per checkout; delete this file and rebuild to make a new one.`n" +
        "window.GH_LOCAL_KEY = '$key';`n"
  [IO.File]::WriteAllText($keyFile, $js, (New-Object Text.UTF8Encoding $false))
  'New key written to app\js\local-key.js'
}

$syncFile = Join-Path $root 'app\service\sync-key.txt'
if (-not (Test-Path $syncFile)) {
  $bytes = New-Object byte[] 32
  [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
  $key = [Convert]::ToBase64String($bytes).Replace('+', '-').Replace('/', '_').TrimEnd('=')
  [IO.File]::WriteAllText($syncFile, $key, (New-Object Text.UTF8Encoding $false))
  'New sync key written to app\service\sync-key.txt'
}

$build = Join-Path $root 'app\.buildResult'
if (Test-Path $build) { Remove-Item -Recurse -Force $build }
& tizen build-web -e '.*' -e '*.md' -- (Join-Path $root 'app')
if ($LASTEXITCODE) { throw 'tizen build-web failed' }
& tizen package -t wgt -s $env:PROFILE -- $build
if ($LASTEXITCODE) { throw 'tizen package failed' }
$dist = Join-Path $root 'dist'
New-Item -ItemType Directory -Force $dist | Out-Null
$wgt = Get-ChildItem $build -Filter *.wgt | Sort-Object LastWriteTime -Descending | Select-Object -First 1
Copy-Item $wgt.FullName (Join-Path $dist 'GlassHome.wgt') -Force
Remove-Item -Recurse -Force $build
'Built dist\GlassHome.wgt'
