# Builds SukhnaSlipBridge.apk without Gradle (Android SDK build-tools + Android Studio JDK).
$ErrorActionPreference = 'Stop'
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$sdk  = "$env:LOCALAPPDATA\Android\Sdk"
$bt   = (Get-ChildItem "$sdk\build-tools" | Sort-Object Name | Select-Object -Last 1).FullName
$jar  = (Get-ChildItem "$sdk\platforms" | Sort-Object Name | Select-Object -Last 1).FullName + '\android.jar'
$jdk  = 'C:\Program Files\Android\Android Studio\jbr\bin'
$out  = "$here\build"
$env:JAVA_HOME = Split-Path $jdk; $env:PATH = "$jdk;$env:PATH"   # d8/apksigner need Java 11+
Remove-Item $out -Recurse -Force -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$out\classes" | Out-Null

$res = @()
if (Test-Path "$here\res") {   # 2026-12-21: res/xml/usb_printers.xml (USB device filter)
  & "$bt\aapt2.exe" compile --dir "$here\res" -o "$out\res.zip"; if ($LASTEXITCODE) { throw 'aapt2 compile' }
  $res = @("$out\res.zip")
}
& "$bt\aapt2.exe" link -I $jar --manifest "$here\AndroidManifest.xml" --min-sdk-version 21 --target-sdk-version 28 -o "$out\base.apk" @res; if ($LASTEXITCODE) { throw 'aapt2 link' }
$srcs = @(Get-ChildItem "$here\src" -Recurse -Filter *.java | ForEach-Object FullName)
& "$jdk\javac.exe" -nowarn -source 8 -target 8 -bootclasspath $jar -d "$out\classes" @srcs; if ($LASTEXITCODE) { throw 'javac' }
$cls = @(Get-ChildItem "$out\classes" -Recurse -Filter *.class | ForEach-Object FullName)
& "$bt\d8.bat" --release --min-api 21 --lib $jar --output $out @cls; if ($LASTEXITCODE) { throw 'd8' }

Add-Type -AssemblyName System.IO.Compression.FileSystem
$z = [System.IO.Compression.ZipFile]::Open("$out\base.apk",'Update')
[System.IO.Compression.ZipFileExtensions]::CreateEntryFromFile($z,"$out\classes.dex",'classes.dex') | Out-Null
$z.Dispose()
& "$bt\zipalign.exe" -f -p 4 "$out\base.apk" "$out\aligned.apk"; if ($LASTEXITCODE) { throw 'zipalign' }

# sign with the standard Android debug key (created if missing)
$ks = "$env:USERPROFILE\.android\debug.keystore"
if (-not (Test-Path $ks)) {
  New-Item -ItemType Directory -Force (Split-Path $ks) | Out-Null
  & "$jdk\keytool.exe" -genkeypair -keystore $ks -storepass android -keypass android -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 -dname 'CN=Android Debug,O=Android,C=US' | Out-Null
}
& "$bt\apksigner.bat" sign --ks $ks --ks-pass pass:android --key-pass pass:android --out "$out\SukhnaSlipBridge.apk" "$out\aligned.apk"; if ($LASTEXITCODE) { throw 'apksigner' }
"built $out\SukhnaSlipBridge.apk"
