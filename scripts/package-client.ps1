param(
  [string]$OutputPath = "",
  [string]$PresenceIndex = "C:\informatique\GitHub\presence\index.html"
)

$ErrorActionPreference = "Stop"
$repo = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$binary = Join-Path $repo "src-tauri\target\release\martinews-scribe.exe"

if (-not (Test-Path -LiteralPath $binary -PathType Leaf)) {
  throw "Binaire Tauri Windows absent. Compile d'abord avec pnpm tauri build --no-bundle."
}
if (-not (Test-Path -LiteralPath $PresenceIndex -PathType Leaf)) {
  throw "Fichier Presence introuvable : $PresenceIndex"
}

$outputDirectory = Join-Path $repo "outputs"
New-Item -ItemType Directory -Path $outputDirectory -Force | Out-Null
if ([string]::IsNullOrWhiteSpace($OutputPath)) {
  $OutputPath = "Martinews-Scribe-Client-$(Get-Date -Format 'yyyy-MM-dd').zip"
}
if (-not [IO.Path]::IsPathRooted($OutputPath)) {
  $OutputPath = Join-Path $outputDirectory $OutputPath
}
$OutputPath = [IO.Path]::GetFullPath($OutputPath)
if (Test-Path -LiteralPath $OutputPath) {
  throw "L'archive existe déjà, elle n'a pas été remplacée : $OutputPath"
}

$paths = @(& git -C $repo ls-files --cached --others --exclude-standard)
if ($LASTEXITCODE -ne 0) { throw "Impossible de lire la liste des fichiers Git." }

Add-Type -AssemblyName System.IO.Compression
Add-Type -AssemblyName System.IO.Compression.FileSystem
$stream = $null
$archive = $null
try {
  $stream = [IO.File]::Open($OutputPath, [IO.FileMode]::CreateNew, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
  $archive = [IO.Compression.ZipArchive]::new($stream, [IO.Compression.ZipArchiveMode]::Create, $false)

  foreach ($relativePath in $paths) {
    $normalized = $relativePath.Replace("\", "/")
    if ($normalized -match '^(outputs|work|node_modules|\.git|target|dist|src-tauri/target)/' -or
        $normalized -match '\.tsbuildinfo$' -or
        $normalized -match '(^|/)\.env$' -or
        $normalized -match '(^|/)\.jwt-secret$' -or
        $normalized -match '^server/data/') { continue }
    $source = Join-Path $repo $relativePath
    if (-not (Test-Path -LiteralPath $source -PathType Leaf)) { continue }
    [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
      $archive, $source, $normalized, [IO.Compression.CompressionLevel]::Optimal
    )
  }

  [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
    $archive, $binary, "app/martinews-scribe.exe", [IO.Compression.CompressionLevel]::Optimal
  )
  [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile(
    $archive, $PresenceIndex, "presence/index.html", [IO.Compression.CompressionLevel]::Optimal
  )

  $info = $archive.CreateEntry("PACKAGE-INFO.txt", [IO.Compression.CompressionLevel]::Optimal)
  $writer = [IO.StreamWriter]::new($info.Open(), [Text.Encoding]::UTF8)
  try {
    $writer.WriteLine("Martinews Scribe - client Windows et site statique GitHub Pages")
    $writer.WriteLine("Build : $(Get-Date -Format 'yyyy-MM-dd HH:mm:ss K')")
    $writer.WriteLine("app/martinews-scribe.exe : application Tauri Windows compilee, sans installateur")
    $writer.WriteLine("docs/ : site statique web ; docs/tools contient l’éditeur vidéo OpenReel")
    $writer.WriteLine("public/tools/openreel/ : build OpenReel livré avec le client")
    $writer.WriteLine("presence/index.html : integration Presence pour gerer l'espace et les comptes Scribe")
    $writer.WriteLine("Le client utilise l'API distante configurée dans public/config.js ; aucun secret serveur n'est inclus.")
  } finally { $writer.Dispose() }
} finally {
  if ($null -ne $archive) { $archive.Dispose() }
  if ($null -ne $stream) { $stream.Dispose() }
}

$check = [IO.Compression.ZipFile]::OpenRead($OutputPath)
try {
  $names = @($check.Entries | ForEach-Object FullName)
  $forbidden = @($names | Where-Object { $_ -match '(?i)freecut|free-cut|(^|/)\.env$|\.jwt-secret|(^|/)node_modules/|^server/data/' })
  if ($forbidden.Count) { throw "Forbidden files in client archive: $($forbidden -join ', ')" }
  foreach ($required in @(
    "docs/index.html",
    "docs/tools/openreel/index.html",
    "public/tools/openreel/index.html",
    "app/martinews-scribe.exe",
    "presence/index.html",
    "PACKAGE-INFO.txt"
  )) {
    if ($null -eq $check.GetEntry($required)) { throw "Fichier manquant dans l'archive : $required" }
  }
} finally { $check.Dispose() }

Get-Item -LiteralPath $OutputPath | Select-Object FullName, Length, LastWriteTime
