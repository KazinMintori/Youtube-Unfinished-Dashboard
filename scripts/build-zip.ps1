# Packs the committed extension files into dist/. Runs in Windows PowerShell and pwsh.
$ErrorActionPreference = "Stop"
Set-Location (Split-Path -Parent $PSScriptRoot)

$version = (Get-Content manifest.json -Raw | ConvertFrom-Json).version
$zip = "dist/youtube-unfinished-dashboard-$version.zip"
New-Item -ItemType Directory -Path dist -Force | Out-Null
git archive --format=zip --output $zip HEAD manifest.json archive.js background.js marking.js cursor.js history.js library.js history-page.js bars.js bars.css i18n.js dashboard.html dashboard.js theme.js styles.css icons LICENSE
if ($LASTEXITCODE) { exit $LASTEXITCODE }
Write-Host $zip
