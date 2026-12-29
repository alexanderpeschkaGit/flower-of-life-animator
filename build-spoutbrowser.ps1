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
#
# v2 (2026-12-29): first run failed in this step after 74s with only
# "exit code 1" visible without login. So: build from a short path
# (C:\sb, CEF paths get long), and on failure emit the last log lines
# as ::error:: annotations plus step summary, readable without login.

param([switch]$Inner)

$root = $PSScriptRoot

if (-not $Inner) {
  $ErrorActionPreference = "Continue"
  $log = Join-Path $root "build.log"
  if (Test-Path $log) { Remove-Item $log -Force }
  & pwsh -NoProfile -ExecutionPolicy Bypass -File $PSCommandPath -Inner *>&1 |
    Tee-Object -FilePath $log
  $code = $LASTEXITCODE
  if ($null -eq $code) { $code = 1 }
  if ($code -ne 0) {
    Write-Host "::error::SpoutBrowser build failed with exit code $code - last log lines follow"
    if (Test-Path $log) {
      $tail = Get-Content $log -Tail 80
      foreach ($line in $tail) {
        $escaped = $line -replace '%', '%25' -replace "`r", '%0D'
        Write-Host "::error::$escaped"
      }
      if ($env:GITHUB_STEP_SUMMARY) {
        Add-Content $env:GITHUB_STEP_SUMMARY "## SpoutBrowser build failed (exit $code)"
        Add-Content $env:GITHUB_STEP_SUMMARY '```'
        Add-Content $env:GITHUB_STEP_SUMMARY $tail
        Add-Content $env:GITHUB_STEP_SUMMARY '```'
      }
    }
  }
  exit $code
}

$ErrorActionPreference = "Stop"
try { $PSNativeCommandUseErrorActionPreference = $true } catch {}

function Phase($text) {
  Write-Host ""
  Write-Host "== $text == $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss')"
}

$sbSource = Join-Path $root "sb"
if (-not (Test-Path (Join-Path $sbSource "_SpoutBrowser_generate_solution.bat"))) {
  throw "SpoutBrowser source not found in $sbSource"
}

Phase "Copy source to short path C:\sb"
$sb = "C:\sb"
if (Test-Path $sb) { Remove-Item $sb -Recurse -Force }
Copy-Item $sbSource $sb -Recurse
Write-Host "Source: $sbSource"
Write-Host "Build root: $sb"
Get-PSDrive C | Format-Table Name, Used, Free

$env:CMAKE_POLICY_VERSION_MINIMUM = "3.5"
$env:PYTHONUTF8 = "1"

Phase "Toolchain"
cmake --version
python --version
git --version
where.exe cmake
where.exe python

Phase "Generate Visual Studio solution (downloads + patches CEF)"
Push-Location $sb
try {
  cmd /c "_SpoutBrowser_generate_solution.bat"
  if ($LASTEXITCODE -ne 0) { throw "Solution generation failed ($LASTEXITCODE)" }
} finally {
  Pop-Location
}
Get-ChildItem (Join-Path $sb "_cef_binary") | Format-Table Name

Phase "Build cefclient (Release, x64)"
$build = Get-ChildItem -Directory (Join-Path $sb "_cef_binary\*\build") |
  Select-Object -First 1 -ExpandProperty FullName
if (-not $build) { throw "CEF build directory not found" }
Write-Host "Build dir: $build"
cmake --build $build --config Release --target cefclient --parallel
if ($LASTEXITCODE -ne 0) { throw "cefclient build failed ($LASTEXITCODE)" }

Phase "Package SpoutBrowser folder"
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
