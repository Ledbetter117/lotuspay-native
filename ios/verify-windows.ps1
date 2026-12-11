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
Write-Output 'Portable Swift tests and iOS source parsing passed. Apple SDK builds and iPhone runtime checks are separate.'
