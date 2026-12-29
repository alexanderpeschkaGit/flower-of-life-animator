# Build SpoutBrowser (bntre/SpoutBrowser, pinned upstream commit is
# checked out by the workflow into .\sb) on a GitHub-hosted Windows
# runner with Visual Studio 2022, and package it as
# SpoutBrowser-selfbuilt-win64.zip in the workspace root.
# This script lives outside .github/workflows on purpose: Muse can
# update it directly, and pushing it retriggers the workflow.
# Upstream build: _SpoutBrowser_generate_solution.bat (downloads the
# pinned CEF 142 windows64 distribution, patches it, generates a
# VS17 x64 solution), then build the cefclient target.
# Upstream source contains no watermark/demo code; the checker
# watermark is only in the prebuilt itch.io demo.
# Licenses: SpoutBrowser MIT, CEF BSD-3, Spout BSD-2.

$ErrorActionPreference = "Stop"
try { $PSNativeCommandUseErrorActionPreference = $true } catch {}

$root = $PSScriptRoot
$sb = Join-Path $root "sb"
if (-not (Test-Path (Join-Path $sb "_SpoutBrowser_generate_solution.bat"))) {
  throw "SpoutBrowser source not found in $sb"
}

Write-Host "== Toolchain =="
cmake --version
python --version
git --version

Write-Host "== Generate Visual Studio solution (downloads + patches CEF) =="
Push-Location $sb
try {
  cmd /c "_SpoutBrowser_generate_solution.bat"
  if ($LASTEXITCODE -ne 0) { throw "Solution generation failed ($LASTEXITCODE)" }
} finally {
  Pop-Location
}

Write-Host "== Build cefclient (Release, x64) =="
$build = Get-ChildItem -Directory (Join-Path $sb "_cef_binary\*\build") |
  Select-Object -First 1 -ExpandProperty FullName
if (-not $build) { throw "CEF build directory not found" }
Write-Host "Build dir: $build"
cmake --build $build --config Release --target cefclient --parallel
if ($LASTEXITCODE -ne 0) { throw "cefclient build failed ($LASTEXITCODE)" }

Write-Host "== Package SpoutBrowser folder =="
$exe = Get-ChildItem -Recurse -Filter "cefclient.exe" (Join-Path $sb "_cef_binary") |
  Where-Object { $_.FullName -match "\\Release\\" } |
  Select-Object -First 1
if (-not $exe) { throw "cefclient.exe (Release) not found" }
$src = $exe.Directory.FullName
Write-Host "Output dir: $src"
Get-ChildItem $src | Format-Table Name, Length

$dist = Join-Path $sb "dist\SpoutBrowser"
New-Item -ItemType Directory -Force $dist | Out-Null
Copy-Item "$src\*" $dist -Recurse -Force
# Drop build-only files to keep the download lean.
Get-ChildItem $dist -Recurse -Include *.pdb, *.lib, *.exp |
  Remove-Item -Force
# Match the demo/full naming so existing start .bat files work.
Rename-Item (Join-Path $dist "cefclient.exe") "SpoutBrowser.exe"

foreach ($needed in "SpoutBrowser.exe", "libcef.dll", "icudtl.dat",
                    "resources.pak", "chrome_100_percent.pak") {
  if (-not (Test-Path (Join-Path $dist $needed))) {
    throw "Missing in package: $needed"
  }
}

$zip = Join-Path $root "SpoutBrowser-selfbuilt-win64.zip"
if (Test-Path $zip) { Remove-Item $zip -Force }
Compress-Archive -Path $dist -DestinationPath $zip -Force
Get-Item $zip | Format-Table Name, Length
Write-Host "Done: $zip"
