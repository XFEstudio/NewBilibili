[CmdletBinding()]
param(
    [switch]$ReuseDependencies,
    [switch]$FrameworkDependent
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
function Invoke-CheckedCommand {
    param([string]$Program, [string[]]$Arguments)
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) { throw "$Program exited with code $LASTEXITCODE" }
}

Push-Location $PSScriptRoot
try {
    if (!$ReuseDependencies) {
        Invoke-CheckedCommand npm.cmd @('--prefix', 'ui', 'ci', '--no-fund', '--no-audit')
    }
    Invoke-CheckedCommand npm.cmd @('--prefix', 'ui', 'test')
    Invoke-CheckedCommand npm.cmd @('--prefix', 'ui', 'run', 'build')
    Invoke-CheckedCommand dotnet @('test', 'NewBilibili.sln', '-c', 'Release')
    $name = if ($FrameworkDependent) { 'NewBilibili-win-x64-lite' } else { 'NewBilibili-win-x64' }
    $folder = Join-Path $PSScriptRoot "artifacts/$name"
    $archive = "$folder.zip"
    $staging = Join-Path $PSScriptRoot ('artifacts/staging-' + [Guid]::NewGuid().ToString('N'))
    $publish = @(
        'publish', 'src/NewBilibili/NewBilibili.csproj', '-c', 'Release', '-r', 'win-x64',
        '--self-contained', (!$FrameworkDependent).ToString().ToLowerInvariant(),
        '-p:DebugType=None', '-p:DebugSymbols=false', '-p:PublishSingleFile=true',
        '-p:IncludeNativeLibrariesForSelfExtract=true', '-o', $staging
    )
    if (!$FrameworkDependent) { $publish += '-p:EnableCompressionInSingleFile=true' }
    Invoke-CheckedCommand dotnet $publish
    if (!(Test-Path "$staging/wwwroot/index.html") -or !(Test-Path "$staging/NewBilibili.exe")) {
        throw 'Incomplete application output'
    }
    Copy-Item -LiteralPath 'README.md' -Destination $staging
    foreach ($dependency in 'react','react-dom','scheduler','lucide-react','hls.js') {
        Copy-Item -LiteralPath "ui/node_modules/$dependency/LICENSE" -Destination "$staging/licenses/$dependency.txt"
    }
    if (Test-Path -LiteralPath $folder) {
        $previous = Join-Path $PSScriptRoot ('artifacts/previous-' + [Guid]::NewGuid().ToString('N'))
        try { [System.IO.Directory]::Move($folder, $previous) }
        catch [System.IO.IOException] {
            # A running copy can lock the output directory. Leave it undisturbed.
            $version = (Get-Item -LiteralPath "$staging/NewBilibili.exe").VersionInfo.ProductVersion
            $folder = Join-Path $PSScriptRoot "artifacts/$name-v$version"
            if (Test-Path -LiteralPath $folder) { $folder += '-' + [Guid]::NewGuid().ToString('N').Substring(0,8) }
            Write-Warning "Previous build in use. Publishing to $folder"
        }
    }
    [System.IO.Directory]::Move($staging, $folder)
    Compress-Archive -Path "$folder/*" -DestinationPath $archive -Force
    Write-Output "Executable at $folder/NewBilibili.exe"
    Get-FileHash -LiteralPath $archive -Algorithm SHA256
}
finally {
    Pop-Location
}
