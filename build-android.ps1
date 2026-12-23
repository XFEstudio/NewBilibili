#requires -Version 7.2
[CmdletBinding()]
param(
    [string]$BuildToolsVersion = '36.0.0',
    [string]$SigningDirectory = "$env:LOCALAPPDATA\NewBilibili\AndroidSigning"
)
$ErrorActionPreference = 'Stop'
if (!$IsWindows) { throw '此脚本使用 Windows 用户的 DPAPI 保存签名口令。' }
$android = $env:ANDROID_HOME ?? $env:ANDROID_SDK_ROOT ?? "$env:LOCALAPPDATA\Android\Sdk"
$tools = Join-Path $android "build-tools\$BuildToolsVersion"
$keytool = if ($env:JAVA_HOME) { "$env:JAVA_HOME\bin\keytool.exe" } else { 'keytool.exe' }
$project = 'src/NewBilibili.Android/NewBilibili.Android.csproj'
function Assert-BuildSuccess([string]$step) {
    if ($LASTEXITCODE -ne 0) { throw "$step 失败 ($LASTEXITCODE)" }
}
Push-Location $PSScriptRoot
$oldPassword = $env:NEWBILI_SIGN_PASS
try {
    if (!(Test-Path "$tools\apksigner.bat")) { throw "请安装 Android Build Tools $BuildToolsVersion" }
    if (!(Test-Path 'ui/node_modules')) {
        npm.cmd --prefix ui ci
        Assert-BuildSuccess 'npm ci'
    }
    npm.cmd --prefix ui run build
    Assert-BuildSuccess 'UI'
    dotnet build $project -c Release -t:SignAndroidPackage "-p:AndroidSdkDirectory=$android"
    Assert-BuildSuccess '.NET Android'

    $config = ([xml](Get-Content $project -Raw)).Project.PropertyGroup
    $apk = "src/NewBilibili.Android/bin/Release/$($config.TargetFramework)/$($config.ApplicationId).apk"
    $name = "NewBilibili-Android-$($config.ApplicationDisplayVersion).apk"
    New-Item -ItemType Directory -Force -Path $SigningDirectory,artifacts | Out-Null
    $key = Join-Path $SigningDirectory 'newbilibili.p12'
    $passwordFile = Join-Path $SigningDirectory 'signing.dpapi'
    if (!(Test-Path $key)) {
        if (Test-Path $passwordFile) { throw '签名密钥缺失，请从备份恢复。' }
        $env:NEWBILI_SIGN_PASS = [Convert]::ToBase64String([Security.Cryptography.RandomNumberGenerator]::GetBytes(32))
        ConvertTo-SecureString $env:NEWBILI_SIGN_PASS -AsPlainText -Force | ConvertFrom-SecureString |
            Set-Content -LiteralPath $passwordFile -Encoding ascii
        & $keytool -genkeypair -keystore $key -storetype PKCS12 -alias newbilibili -keyalg RSA -keysize 3072 -validity 10000 -dname 'CN=NewBilibili' -storepass:env NEWBILI_SIGN_PASS -keypass:env NEWBILI_SIGN_PASS
        Assert-BuildSuccess 'keytool'
    } else {
        $secure = ConvertTo-SecureString (Get-Content -Raw -LiteralPath $passwordFile).Trim()
        $env:NEWBILI_SIGN_PASS = [Net.NetworkCredential]::new('', $secure).Password
    }
    $aligned = "artifacts/aligned-$name"
    & "$tools\zipalign.exe" -f -P 16 4 $apk $aligned
    Assert-BuildSuccess 'zipalign'
    & "$tools\apksigner.bat" sign --ks $key --ks-key-alias newbilibili --ks-pass env:NEWBILI_SIGN_PASS --key-pass env:NEWBILI_SIGN_PASS --out "artifacts/$name" $aligned
    Assert-BuildSuccess 'apksigner'
    & "$tools\apksigner.bat" verify --verbose --print-certs "artifacts/$name"
    Assert-BuildSuccess 'signature'
    & "$tools\zipalign.exe" -c -P 16 4 "artifacts/$name"
    Assert-BuildSuccess 'alignment'
    & "$tools\aapt.exe" dump badging "artifacts/$name" | Select-String '^(package|native-code|sdkVersion|targetSdkVersion):'
    Assert-BuildSuccess 'aapt'
    Remove-Item -LiteralPath $aligned
    Get-FileHash -Algorithm SHA256 "artifacts/$name" | Format-List
} finally {
    $env:NEWBILI_SIGN_PASS = $oldPassword
    Pop-Location
}
