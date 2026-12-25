# Vertex Backup Verification Script
# Verifies that a backup is complete and uncorrupted.
# Usage: .\vertex-verify.ps1 -BackupPath "C:\Users\respo\Vertex-Backups\Vertex-Reconcile_2026-12-25_..."

param(
    [string]$BackupPath
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $BackupPath)) {
    Write-Error "Backup path does not exist: $BackupPath"
    exit 1
}

$manifestPath = Join-Path $BackupPath "backup-manifest.json"
$checksumPath = Join-Path $BackupPath "backup-checksums.json"

if (-not (Test-Path $manifestPath)) {
    Write-Error "Manifest missing: $manifestPath"
    exit 1
}

if (-not (Test-Path $checksumPath)) {
    Write-Error "Checksums missing: $checksumPath"
    exit 1
}

$manifest = Get-Content $manifestPath | ConvertFrom-Json
$checksums = Get-Content $checksumPath | ConvertFrom-Json

# Verify file count
$actualFiles = (Get-ChildItem -Path $BackupPath -Recurse -File).Count - 2  # Exclude manifest and checksums
if ($actualFiles -ne $manifest.files) {
    Write-Error "File count mismatch: expected $($manifest.files), got $actualFiles"
    exit 1
}

# Verify checksums
$failed = 0
foreach ($entry in $checksums.PSObject.Properties) {
    $relativePath = $entry.Name
    $expectedHash = $entry.Value
    $filePath = Join-Path $BackupPath $relativePath
    if (-not (Test-Path $filePath)) {
        Write-Error "Missing file: $relativePath"
        $failed++
        continue
    }
    $actualHash = (Get-FileHash $filePath -Algorithm SHA256).Hash
    if ($actualHash -ne $expectedHash) {
        Write-Error "Checksum mismatch: $relativePath"
        $failed++
    }
}

if ($failed -gt 0) {
    Write-Error "Verification failed: $failed file(s) corrupted or missing"
    exit 1
}

Write-Output "VERIFIED: $($manifest.files) files, all checksums match"
exit 0