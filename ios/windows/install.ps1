#Requires -Version 5.1
<#
.SYNOPSIS
Check USB connectivity or install a registered-device LotusPay IPA without launching it.
.DESCRIPTION
Run -Prepare once with internet access to cache the pinned Python tool from PyPI.
All other runs use the offline cache. The default preflight prints a device count.
For an install, supply the build's SHA-256, expected bundle ID, and the owner's
registered USB device ID. The -Install switch authorizes the transfer to that phone.
Preflight checks the digest and embedded metadata. iOS verifies the app signature.
.EXAMPLE
.\ios\windows\install.ps1 -Prepare
.EXAMPLE
.\ios\windows\install.ps1
.EXAMPLE
.\ios\windows\install.ps1 -Ipa .\build\LotusPay.ipa -ExpectedSha256 $hash -ExpectedBundleId $bundle -Udid $phone
.EXAMPLE
.\ios\windows\install.ps1 -Ipa .\build\LotusPay.ipa -ExpectedSha256 $hash -ExpectedBundleId $bundle -Udid $phone -Install
#>
[CmdletBinding(DefaultParameterSetName = 'Check')]
param(
    [Parameter(Mandatory, ParameterSetName = 'Prepare')][switch]$Prepare,
    [Parameter(ParameterSetName = 'Check')][string]$Ipa,
    [Parameter(ParameterSetName = 'Check')][string]$ExpectedSha256,
    [Parameter(ParameterSetName = 'Check')][string]$ExpectedBundleId,
    [Parameter(ParameterSetName = 'Check')][string]$Udid,
    [Parameter(ParameterSetName = 'Check')][switch]$Install
)
$ErrorActionPreference = 'Stop'
$uv = Get-Command uv -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $uv) { throw 'Install uv from https://docs.astral.sh/uv/ and run install.ps1 -Prepare.' }
$run = @('run', '--no-project', '--no-config', '--no-python-downloads', '--default-index', 'https://pypi.org/simple')
if (-not $Prepare) { $run += '--offline' }
$run += @('--script', (Join-Path $PSScriptRoot 'usb_install.py'))
if ($Prepare) { $run += '--version' }
if ($Ipa) { $run += @('--ipa', $Ipa) }
if ($ExpectedSha256) { $run += @('--sha256', $ExpectedSha256) }
if ($ExpectedBundleId) { $run += @('--bundle-id', $ExpectedBundleId) }
if ($Udid) { $run += @('--udid', $Udid) }
if ($Install) { $run += '--install' }
& $uv.Source @run
exit $LASTEXITCODE
