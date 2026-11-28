# Creates or reuses Pulse's local code-signing certificate and signs an EXE.
# Usage: .\Sign-Pulse-Local.ps1 -ExePath target\release\pulse.exe
param(
  [Parameter(Mandatory = $true)][string]$ExePath,
  [string]$CertDir = (Join-Path $env:LOCALAPPDATA "Pulse\Certificates"),
  [string]$PublicCerOut,
  [SecureString]$Password
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path -LiteralPath $ExePath -PathType Leaf)) { throw "EXE not found: $ExePath" }
$ExePath = (Resolve-Path -LiteralPath $ExePath).Path
if (-not $PublicCerOut) { $PublicCerOut = Join-Path (Split-Path $ExePath -Parent) "pulse-public.cer" }
New-Item -ItemType Directory -Force -Path $CertDir | Out-Null

$pfxPath = Join-Path $CertDir "pulse-codesign.pfx"
if (-not $Password) { $Password = Read-Host "Password for Pulse's signing certificate" -AsSecureString }

if (-not (Test-Path $pfxPath)) {
  Write-Host "Creating Pulse code-signing certificate..."
  $signCert = New-SelfSignedCertificate `
    -Type CodeSigningCert `
    -Subject "CN=Pulse, O=Pulse, C=US" `
    -KeyAlgorithm RSA `
    -KeyLength 2048 `
    -HashAlgorithm SHA256 `
    -CertStoreLocation "Cert:\CurrentUser\My" `
    -KeyExportPolicy Exportable `
    -NotAfter (Get-Date).AddYears(5)
  Export-PfxCertificate -Cert $signCert -FilePath $pfxPath -Password $Password | Out-Null
} else {
  Write-Host "Reusing existing certificate"
  $signCert = Import-PfxCertificate -FilePath $pfxPath -CertStoreLocation "Cert:\CurrentUser\My" -Password $Password -Exportable |
    Where-Object HasPrivateKey | Select-Object -First 1
}
if (-not $signCert) { throw "Couldn't load the signing certificate with its private key." }
Export-Certificate -Cert $signCert -FilePath $PublicCerOut -Type CERT | Out-Null

Write-Host "Signing EXE..."
try {
  Set-AuthenticodeSignature -FilePath $ExePath -Certificate $signCert -TimestampServer "http://timestamp.digicert.com" -HashAlgorithm SHA256 | Out-Null
} catch {
  Write-Warning "Timestamp server not reachable. Signing without a timestamp."
  Set-AuthenticodeSignature -FilePath $ExePath -Certificate $signCert -HashAlgorithm SHA256 | Out-Null
}

# A self-made certificate shows "not trusted" on PCs that don't have it: that's expected.
# What matters is that the file now carries Pulse's signature.
$sig = Get-AuthenticodeSignature -FilePath $ExePath
if (-not $sig.SignerCertificate -or $sig.SignerCertificate.Thumbprint -ne $signCert.Thumbprint) { throw "The EXE was not signed." }

Write-Host ("Signed by:   " + $sig.SignerCertificate.Subject)
Write-Host ("Status:      " + $sig.Status)
Write-Host ("Timestamp:   " + $(if ($sig.TimeStamperCertificate) { "present" } else { "none" }))
Write-Host ("Certificate: " + $PublicCerOut)
