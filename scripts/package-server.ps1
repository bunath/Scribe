param([string]$OutputPath = "")

$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$serverRoot = Join-Path $repo "server"
$outputDirectory = Join-Path $repo "outputs"
New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
if ([string]::IsNullOrWhiteSpace($OutputPath)) {
  $OutputPath = "Martinews-Scribe-Server-$(Get-Date -Format 'yyyy-MM-dd-HHmm').zip"
}
if (-not [IO.Path]::IsPathRooted($OutputPath)) { $OutputPath = Join-Path $outputDirectory $OutputPath }
$OutputPath = [IO.Path]::GetFullPath($OutputPath)
if (Test-Path -LiteralPath $OutputPath) { throw "L’archive existe déjà et ne sera pas remplacée : $OutputPath" }

$files = Get-ChildItem -LiteralPath $serverRoot -File -Recurse | Where-Object {
  $relative = $_.FullName.Substring($serverRoot.Length).TrimStart('\','/') -replace '\\','/'
  $relative -notmatch '(^|/)node_modules/' -and
  $relative -notmatch '(^|/)data/' -and
  $relative -notmatch '(^|/)\.env$' -and
  $relative -notmatch '(^|/)\.jwt-secret$'
}
foreach ($required in @("package.json", "package-lock.json", "src/index.js", "scripts/migrate-workspaces.js", "sql/schema.sql", "deploy/martinews-scribe.service")) {
  if (-not ($files | Where-Object { ($_.FullName.Substring($serverRoot.Length).TrimStart('\','/') -replace '\\','/') -eq $required })) {
    throw "Fichier serveur requis absent : $required"
  }
}

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$stream = $null
$archive = $null
try {
  $stream = [IO.File]::Open($OutputPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
  $archive = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create, $false)
  foreach ($file in $files) {
    $relative = $file.FullName.Substring($serverRoot.Length).TrimStart('\','/') -replace '\\','/'
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($archive, $file.FullName, "server/$relative", [IO.Compression.CompressionLevel]::Optimal)
  }
  $info = $archive.CreateEntry("SERVER-PACKAGE-INFO.txt", [IO.Compression.CompressionLevel]::Optimal)
  $writer = [IO.StreamWriter]::new($info.Open(), [Text.Encoding]::UTF8)
  try {
    $writer.WriteLine("Martinews Scribe API - code seulement")
    $writer.WriteLine("Archive creee : $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss K')")
    $writer.WriteLine("Aucun .env, mot de passe, donnees ou node_modules n'est inclus.")
    $writer.WriteLine("Verifier DATA_DIR et creer une sauvegarde avant toute migration ou activation.")
  } finally { $writer.Dispose() }
} finally {
  if ($null -ne $archive) { $archive.Dispose() }
  if ($null -ne $stream) { $stream.Dispose() }
}

$check = [IO.Compression.ZipFile]::OpenRead($OutputPath)
try {
  $names = @($check.Entries | ForEach-Object FullName)
  foreach ($required in @("server/package.json", "server/src/index.js", "server/scripts/migrate-workspaces.js", "server/sql/schema.sql", "SERVER-PACKAGE-INFO.txt")) {
    if ($required -notin $names) { throw "Fichier manquant dans l'archive : $required" }
  }
  $forbidden = @($names | Where-Object { $_ -match '(?i)(^|/)\.env$|node_modules|\.jwt-secret|server/data/' })
  if ($forbidden.Count) { throw "Elements interdits dans l'archive : $($forbidden -join ', ')" }
} finally { $check.Dispose() }

Get-Item -LiteralPath $OutputPath | Select-Object FullName, Length, LastWriteTime
