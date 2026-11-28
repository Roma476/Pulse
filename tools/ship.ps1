# One command for a release: build, sign, make and sign the installer, write latest.json.
#   .\tools\ship.ps1 -SiteDir C:\Users\itsjo\Downloads\pulse-site -NoDeploy
# Without -NoDeploy it also uploads to Cloudflare Pages (see release.ps1).
param(
    [Parameter(Mandatory = $true)][string]$SiteDir,
    [string]$CertDir = (Join-Path $env:USERPROFILE "Pulse-Certs"),
    [switch]$NoDeploy
)
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
Set-Location $root
$version = (Select-String -Path Cargo.toml -Pattern '^version = "(.+)"' | Select-Object -First 1).Matches[0].Groups[1].Value
$iscc = "$env:LOCALAPPDATA\Programs\Inno Setup 6\ISCC.exe"
if (-not (Test-Path $iscc)) { throw "Inno Setup 6 not found: $iscc" }
$pw = Read-Host "Pulse signing certificate password" -AsSecureString

cargo build --release
if ($LASTEXITCODE) { throw "Build failed" }
& "$PSScriptRoot\Sign-Pulse-Local.ps1" -ExePath target\release\pulse.exe -CertDir $CertDir -Password $pw
& $iscc "/DAppVersion=$version" installer\pulse.iss
if ($LASTEXITCODE) { throw "Installer build failed" }
& "$PSScriptRoot\Sign-Pulse-Local.ps1" -ExePath "target\installer\PulseSetup-$version.exe" -CertDir $CertDir -Password $pw
& "$PSScriptRoot\release.ps1" -SiteDir $SiteDir -NoDeploy:$NoDeploy
