# Builds nyx-fetch (the plugin's Encrypted Client Hello downloader) and installs it where nyx-media looks for it:
#   %LOCALAPPDATA%\Programs\nyx-media\nyx-fetch.exe
# Needs Rust (cargo) with the MSVC toolchain, plus CMake and NASM for aws-lc. Run it from any folder:
#   powershell -ExecutionPolicy Bypass -File <plugin folder>\tools\install.ps1
$ErrorActionPreference = 'Stop'

$source = Join-Path $PSScriptRoot 'nyx-fetch'
$target = Join-Path $env:LOCALAPPDATA 'Programs\nyx-media'
$build = Join-Path $env:TEMP 'nyx-fetch-build'

if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    throw 'cargo was not found. Install Rust from https://rustup.rs and run this script again.'
}

$env:CARGO_TARGET_DIR = $build
cargo build --release --locked --manifest-path (Join-Path $source 'Cargo.toml')
if ($LASTEXITCODE -ne 0) { throw "cargo build failed with exit code $LASTEXITCODE" }

New-Item -ItemType Directory -Force $target | Out-Null
Copy-Item (Join-Path $build 'release\nyx-fetch.exe') (Join-Path $target 'nyx-fetch.exe') -Force
Write-Host "nyx-fetch installed in $target"
