# Vertex Database Export (staging only)
# Prepares a database export workflow for the staging Supabase project.
# DO NOT run against production without explicit approval.
# Usage: .\vertex-db-export.ps1 -ProjectRef "wdiiuuopujutpexbwvjm" -DryRun

param(
    [string]$ProjectRef = "wdiiuuopujutpexbwvjm",
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"

Write-Output "=== Vertex DB Export (staging only) ==="
Write-Output "Project ref: $ProjectRef"
Write-Output "WARNING: Only run against staging. Never production."

# Check for Supabase CLI
$supabase = Get-Command supabase -ErrorAction SilentlyContinue
if (-not $supabase) {
    Write-Output "Supabase CLI not found. Install from https://supabase.com/docs/guides/cli"
    Write-Output "Then run: supabase login (interactive browser)"
    Write-Output "Then: supabase link --project-ref $ProjectRef"
    exit 0
}

# Check for pg_dump
$pgdump = Get-Command pg_dump -ErrorAction SilentlyContinue
if (-not $pgdump) {
    Write-Output "pg_dump not found. Install PostgreSQL client tools."
    exit 0
}

$exportDir = "C:\Users\respo\Vertex-Backups\db-exports"
if (-not (Test-Path $exportDir)) { New-Item -ItemType Directory -Force -Path $exportDir | Out-Null }

$timestamp = Get-Date -Format "yyyy-MM-dd_HH-mm-ss"
$outFile = Join-Path $exportDir "vertex-staging_${timestamp}.sql"

if ($DryRun) {
    Write-Output "DRYRUN: would export to $outFile"
    Write-Output "Command: supabase db dump --linked -f $outFile"
    exit 0
}

# This is a template; actual execution requires CLI login
Write-Output "To execute (after CLI login):"
Write-Output "  supabase link --project-ref $ProjectRef"
Write-Output "  supabase db dump --linked -f $outFile"
Write-Output "Then verify: Get-Content $outFile | Select-String 'CREATE TABLE' | Measure-Object"