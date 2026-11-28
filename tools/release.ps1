# Publishes a Pulse release from this PC, no GitHub needed: signs the installer with the
# release key, writes latest.json, and uploads the site to Cloudflare Pages.
#
# 1. cargo build --release, then build and Authenticode-sign the installer as usual
#    (target\installer\PulseSetup-X.Y.Z.exe). The release signature covers its exact bytes,
#    so nothing may change the installer after this script signs it.
# 2. .\tools\release.ps1 -SiteDir C:\path\to\the\pulse-site\folder
#    Options: -KeyFile (default %LOCALAPPDATA%\Pulse\release-key.pem), -Notice "text shown in Pulse",
#    -NoDeploy (write the files, upload later with: npx wrangler pages deploy <SiteDir> --project-name pulse-player)
param(
    [Parameter(Mandatory = $true)][string]$SiteDir,
    [string]$KeyFile = (Join-Path $env:LOCALAPPDATA "Pulse\release-key.pem"),
    [string]$Notice = "",
    [string]$Project = "pulse-player",
    [switch]$NoDeploy
)
$ErrorActionPreference = "Stop"
$root = Split-Path $PSScriptRoot -Parent
$version = (Select-String -Path "$root\Cargo.toml" -Pattern '^version = "(.+)"' | Select-Object -First 1).Matches[0].Groups[1].Value
$setup = Join-Path $root "target\installer\PulseSetup-$version.exe"
if (-not (Test-Path $setup)) { throw "Build the installer first: $setup not found" }
if (-not (Test-Path $SiteDir -PathType Container)) { throw "Site folder not found: $SiteDir" }
if (-not (Test-Path $KeyFile)) { throw "Release key not found: $KeyFile" }

# OpenSSL 3 (comes with Git for Windows) signs Ed25519 over the whole file, as the workflow does.
$openssl = @("$env:ProgramFiles\Git\usr\bin\openssl.exe", "$env:ProgramFiles\Git\mingw64\bin\openssl.exe") | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $openssl -or -not ((& $openssl version) -match '^OpenSSL 3')) { throw "OpenSSL 3 not found (Git for Windows has it)" }
$sig = Join-Path $env:TEMP "pulse-setup.sig"
& $openssl pkeyutl -sign -inkey $KeyFile -rawin -in $setup -out $sig
if ($LASTEXITCODE) { throw "Signing failed" }
# It must check out with the key built into Pulse, or nothing is published.
& $openssl pkeyutl -verify -pubin -inkey "$root\installer\update-key.pub.pem" -rawin -in $setup -sigfile $sig
if ($LASTEXITCODE) { throw "The signature doesn't match installer\update-key.pub.pem: wrong key file?" }

$name = Split-Path $setup -Leaf
Copy-Item $setup (Join-Path $SiteDir $name) -Force
# The download buttons on the site always point at PulseSetup.exe: keep it the newest.
Copy-Item $setup (Join-Path $SiteDir "PulseSetup.exe") -Force
$manifest = [ordered]@{
    version   = $version
    installer = "https://www.listen2pulse.run.place/$name"
    name      = $name
    size      = (Get-Item $setup).Length
    sha256    = (Get-FileHash $setup -Algorithm SHA256).Hash.ToLower()
    signature = [Convert]::ToBase64String([IO.File]::ReadAllBytes($sig))
    page      = "https://www.listen2pulse.run.place/download/"
}
if ($Notice) { $manifest.notice = $Notice }
# No byte-order mark: Pulse's JSON reader rejects one.
[IO.File]::WriteAllText((Join-Path $SiteDir "latest.json"), ($manifest | ConvertTo-Json), (New-Object Text.UTF8Encoding $false))
Write-Host "Wrote $name and latest.json for $version in $SiteDir" -ForegroundColor Green

if ($NoDeploy) { return }
npx wrangler pages deploy $SiteDir --project-name $Project --branch main
if ($LASTEXITCODE) { throw "Upload failed (run 'npx wrangler login' once if it asks you to sign in)" }
Write-Host "Live: https://www.listen2pulse.run.place/latest.json" -ForegroundColor Green
