# Builds frame-sync\out\GlassHomeSync.apk for the Frameo photo frame (Android 6, no Gradle).
# Uses the shared key in app\service\sync-key.txt (made by scripts\build.ps1).
param([string]$TvBase = 'http://192.168.0.122:8090')
$ErrorActionPreference = 'Continue'   # the Android tools write progress to stderr; exit codes are checked instead
$here = $PSScriptRoot
$root = Split-Path -Parent $here
$tools = Join-Path $env:USERPROFILE 'glass-home-tools'
$jdk = (Get-ChildItem (Join-Path $tools 'jdk') -Directory | Select-Object -First 1).FullName
$bt = (Get-ChildItem (Join-Path $tools 'android-sdk\bt') -Directory | Select-Object -First 1).FullName
$androidJar = (Get-ChildItem (Join-Path $tools 'android-sdk\pl') -Recurse -Filter android.jar | Select-Object -First 1).FullName
$keyFile = Join-Path $root 'app\service\sync-key.txt'
if (-not (Test-Path $keyFile)) { throw 'Run scripts\build.ps1 first so the sync key exists.' }
$key = (Get-Content $keyFile -Raw).Trim()

$out = Join-Path $here 'out'
if (Test-Path $out) { Remove-Item -Recurse -Force $out }
New-Item -ItemType Directory -Force "$out\gen\au\glasshome\framesync", "$out\classes", "$out\dex" | Out-Null
$cfg = "package au.glasshome.framesync;`nfinal class Config {`n    static final String BASE = `"$TvBase`";`n    static final String KEY = `"$key`";`n}`n"
[IO.File]::WriteAllText("$out\gen\au\glasshome\framesync\Config.java", $cfg, (New-Object Text.UTF8Encoding $false))

$src = @(Get-ChildItem (Join-Path $here 'src') -Recurse -Filter *.java | ForEach-Object FullName) + "$out\gen\au\glasshome\framesync\Config.java"
& "$jdk\bin\javac.exe" -source 8 -target 8 -nowarn -encoding UTF-8 -bootclasspath $androidJar -d "$out\classes" @src
if ($LASTEXITCODE) { throw 'javac failed' }
$classes = Get-ChildItem "$out\classes" -Recurse -Filter *.class | ForEach-Object FullName
$env:JAVA_HOME = $jdk; $env:PATH = "$jdk\bin;$env:PATH"
& "$bt\d8.bat" --release --min-api 21 --lib $androidJar --output "$out\dex" @classes
if ($LASTEXITCODE) { throw 'd8 failed' }

& "$bt\aapt2.exe" link -o "$out\unsigned.apk" -I $androidJar --manifest (Join-Path $here 'AndroidManifest.xml') `
    --min-sdk-version 21 --target-sdk-version 22 --version-code 7 --version-name 1.0.6
if ($LASTEXITCODE) { throw 'aapt2 link failed' }
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::Open("$out\unsigned.apk", 'Update')
[IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip, "$out\dex\classes.dex", 'classes.dex') | Out-Null
$zip.Dispose()

& "$bt\zipalign.exe" -f -p 4 "$out\unsigned.apk" "$out\aligned.apk"
if ($LASTEXITCODE) { throw 'zipalign failed' }
$ks = Join-Path $env:USERPROFILE '.glass-home-secrets\frame-sync.keystore'
if (-not (Test-Path $ks)) {
  & "$jdk\bin\keytool.exe" -genkeypair -keystore $ks -storepass glasshome -keypass glasshome -alias sync `
      -keyalg RSA -keysize 2048 -validity 10000 -dname 'CN=Glass Home Sync' 2>$null
}
& "$bt\apksigner.bat" sign --ks $ks --ks-pass pass:glasshome --key-pass pass:glasshome --out "$out\GlassHomeSync.apk" "$out\aligned.apk"
if ($LASTEXITCODE) { throw 'apksigner failed' }
"Built $out\GlassHomeSync.apk"
