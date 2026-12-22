# Installs dist\GlassHome.wgt on the TV (Developer Mode must be on) and opens it (Windows version of install.sh).
# Installing over an existing copy keeps your uploaded photos and shortcuts.
[CmdletBinding(DefaultParameterSetName='InstallAndOpen')]
param(
    [Parameter(Mandatory, ParameterSetName='InstallOnly')][switch]$InstallOnly,
    [Parameter(Mandatory, ParameterSetName='OpenOnly')][switch]$OpenOnly
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
. (Join-Path $PSScriptRoot 'tizen-env.ps1')
$dist = Join-Path $root 'dist'
if (-not $OpenOnly -and -not (Test-Path (Join-Path $dist 'GlassHome.wgt'))) { throw 'Run scripts\build.ps1 first.' }
& sdb connect $env:TV
if ($LASTEXITCODE) { throw 'sdb connect failed' }
if (-not $OpenOnly) {
    & tizen install-permit -s $env:TV
    if ($LASTEXITCODE) { throw 'tizen install-permit failed' }
    & tizen install -s $env:TV -n GlassHome.wgt -- $dist
    if ($LASTEXITCODE) { throw 'tizen install failed' }
}
if (-not $InstallOnly) {
    & tizen run -s $env:TV -p $env:APP_ID
    if ($LASTEXITCODE) { throw 'tizen run failed' }
}
