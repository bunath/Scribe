$ErrorActionPreference = 'Stop'
$scriptPath = Join-Path $PSScriptRoot 'build-video-tools.mjs'
& node $scriptPath --force
if ($LASTEXITCODE -ne 0) { throw "Échec de construction d’OpenReel (code $LASTEXITCODE)." }
