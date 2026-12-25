# Vertex Restore Script
# Restores from a backup to a target directory (never overwrites source directly).
# Usage: .\vertex-restore.ps1 -BackupPath "..." -TargetDir "C:\temp\restore-test"

param(
    [string]$BackupPath,
    [string]$TargetDir = ""
)

$ErrorActionPreference = "Stop"

if (-not (Test-Path $BackupPath)) {
    Write-Error "Backup path does not exist: $BackupPath"
    exit 1
}

# Default target: temp restore directory
if ($TargetDir -eq "") {
    $TargetDir = "C:\Users\respo\AppData\Local\Temp\opencode\vertex-restore-$(Get-Date -Format 'yyyyMMddHHmmss')"
}

# Verify backup first
$verifyResult = & (Join-Path $PSScriptRoot "vertex-verify.ps1") -BackupPath $BackupPath
if ($LASTEXITCODE -ne 0) {
    Write-Error "Backup verification failed. Aborting restore."
    exit 1
}

# Create target directory
if (Test-Path $TargetDir) {
    Remove-Item $TargetDir -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $TargetDir | Out-Null

# Copy all files except manifest and checksums
$manifestPath = Join-Path $BackupPath "backup-manifest.json"
$manifest = Get-Content $manifestPath | ConvertFrom-Json

Get-ChildItem -Path $BackupPath -Recurse -File | Where-Object {
    $_.Name -ne "backup-manifest.json" -and $_.Name -ne "backup-checksums.json"
} | ForEach-Object {
    $relativePath = $_.FullName.Substring($BackupPath.Length + 1)
    $destPath = Join-Path $TargetDir $relativePath
    $destDir = Split-Path $destPath -Parent
    if (-not (Test-Path $destDir)) {
        New-Item -ItemType Directory -Force -Path $destDir | Out-Null
    }
    Copy-Item $_.FullName $destPath -Force
}

# Save manifest to target for reference
Copy-Item $manifestPath (Join-Path $TargetDir "backup-manifest.json") -Force

Write-Output "RESTORE COMPLETE: $TargetDir"
Write-Output "Restored $($manifest.files) files from backup dated $($manifest.timestamp)"
Write-Output "Git commit: $($manifest.gitCommit)"
Write-Output "Target: $TargetDir"