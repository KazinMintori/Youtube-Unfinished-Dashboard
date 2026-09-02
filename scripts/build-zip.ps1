# Build and package script for YouTube Unfinished Dashboard Extension
$ErrorActionPreference = "Stop"

$Root = Split-Path -Parent $PSScriptRoot
$ManifestPath = Join-Path $Root "manifest.json"

if (!(Test-Path $ManifestPath)) {
    Write-Error "manifest.json not found in $Root"
    exit 1
}

$Manifest = Get-Content $ManifestPath -Raw | ConvertFrom-Json
$Version = $Manifest.version
$DistDir = Join-Path $Root "dist"
$ZipName = "youtube-unfinished-dashboard-$Version.zip"
$ZipPath = Join-Path $DistDir $ZipName

if (!(Test-Path $DistDir)) {
    New-Item -ItemType Directory -Path $DistDir -Force | Out-Null
}

if (Test-Path $ZipPath) {
    Remove-Item $ZipPath -Force
}

$FilesToInclude = @(
    "manifest.json",
    "background.js",
    "dashboard.html",
    "dashboard.js",
    "i18n.js",
    "popup.html",
    "popup.js",
    "scanner.js",
    "styles.css",
    "README.md",
    "LICENSE"
)

$TempDir = Join-Path $DistDir "temp_package"
if (Test-Path $TempDir) {
    Remove-Item $TempDir -Recurse -Force
}
New-Item -ItemType Directory -Path $TempDir -Force | Out-Null

foreach ($file in $FilesToInclude) {
    $src = Join-Path $Root $file
    if (Test-Path $src) {
        Copy-Item -Path $src -Destination $TempDir -Force
    } else {
        Write-Warning "File not found: $file"
    }
}

Compress-Archive -Path "$TempDir\*" -DestinationPath $ZipPath -Force
Remove-Item $TempDir -Recurse -Force

Write-Host "========================================" -ForegroundColor Green
Write-Host " Successfully packaged version $Version!" -ForegroundColor Green
Write-Host " Output: $ZipPath" -ForegroundColor Cyan
Write-Host "========================================" -ForegroundColor Green
