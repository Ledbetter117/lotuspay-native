# Run from a Windows account with Swift for Windows and the Visual C++ build tools.
$ErrorActionPreference = 'Stop'
$env:Path = [Environment]::GetEnvironmentVariable('Path', 'User') + ';' + $env:Path
if (-not $env:SDKROOT) { $env:SDKROOT = [Environment]::GetEnvironmentVariable('SDKROOT', 'User') }
if (-not (Get-Command swift -ErrorAction SilentlyContinue)) { throw 'Install Swift for Windows and reopen PowerShell.' }
if ($env:SDKROOT) {
    $developer = Split-Path -Parent (Split-Path -Parent ($env:SDKROOT.TrimEnd('\')))
    $xctest = Get-ChildItem -Path (Join-Path $developer 'Library\XCTest-*\usr\bin64\XCTest.dll') -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($xctest) { $env:Path = $xctest.DirectoryName + ';' + $env:Path }
}
swift --version
if ($LASTEXITCODE) { exit $LASTEXITCODE }
foreach ($package in 'PayCore', 'LotusData', 'LotusReports') {
    swift test --package-path (Join-Path $PSScriptRoot "Packages\$package")
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
}
$sources = @(Get-ChildItem -LiteralPath (Join-Path $PSScriptRoot 'LotusPayApp'), (Join-Path $PSScriptRoot 'LotusPayUITests') -Filter '*.swift' -File |
    ForEach-Object FullName)
swiftc -frontend -parse @sources
if ($LASTEXITCODE) { exit $LASTEXITCODE }

$python = Get-Command python -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
if (-not $python) { throw 'Install Python 3 to run the iOS artifact verifier tests.' }
& $python.Source -B -m unittest (Join-Path $PSScriptRoot 'test_iphone_artifact.py')
if ($LASTEXITCODE) { exit $LASTEXITCODE }

$repoRoot = Split-Path -Parent $PSScriptRoot
if (Test-Path -LiteralPath (Join-Path $repoRoot 'scripts\package_iphone_kit.py')) {
    & $python.Source -B -m unittest (Join-Path $repoRoot 'scripts\test_packaging_and_sentinel.py')
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
}

$usbTest = Join-Path $PSScriptRoot 'windows\test_usb_install.py'
$prevEap = $ErrorActionPreference
$ErrorActionPreference = 'Continue'
& $python.Source -B -c 'import pymobiledevice3' >$null 2>&1
$hasPymobile = ($LASTEXITCODE -eq 0)
$ErrorActionPreference = $prevEap
if ($hasPymobile) {
    & $python.Source -B -m unittest $usbTest
    if ($LASTEXITCODE) { exit $LASTEXITCODE }
} else {
    $uv = Get-Command uv -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    if ($uv) {
        $ErrorActionPreference = 'Continue'
        & $uv.Source run --no-project --no-config --no-python-downloads --offline --with pymobiledevice3==11.75.0 python -B -c 'import pymobiledevice3' >$null 2>&1
        $hasCachedUv = ($LASTEXITCODE -eq 0)
        $ErrorActionPreference = $prevEap
        if ($hasCachedUv) {
            & $uv.Source run --no-project --no-config --no-python-downloads --offline --with pymobiledevice3==11.75.0 python -B -m unittest $usbTest
            if ($LASTEXITCODE) { exit $LASTEXITCODE }
        } else {
            Write-Warning 'Skipping ios/windows/test_usb_install.py (pymobiledevice3 not cached offline; run ios\windows\install.ps1 -Prepare to cache it).'
        }
    } else {
        Write-Warning 'Skipping ios/windows/test_usb_install.py (uv / pymobiledevice3 not installed).'
    }
}

Write-Output 'Portable Swift tests, iOS source parsing, and Python verifier tests passed. Apple SDK builds and iPhone runtime checks are separate.'
