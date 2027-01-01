# Vertex Production Database Export (owner-run, read-only)
# Exports the production Supabase database to C:\Users\respo\Vertex-Backups\db
# using the locally authenticated Supabase CLI. Never prints secret values and
# refuses to run unless the explicitly confirmed production project ref matches.
#
# Prerequisites (owner only, interactive):
#   supabase login
#   supabase link --project-ref xeqxxyamqyocjjgbgjaj
# Then:
#   powershell -ExecutionPolicy Bypass -File .\scripts\backup\vertex-prod-db-dump.ps1 -ConfirmProductionRef xeqxxyamqyocjjgbgjaj
#   powershell -ExecutionPolicy Bypass -File .\scripts\backup\vertex-prod-db-dump.ps1 -ConfirmProductionRef xeqxxyamqyocjjgbgjaj -DryRun

param(
    [Parameter(Mandatory = $true)]
    [string]$ConfirmProductionRef,
    [switch]$DryRun
)

$ErrorActionPreference = "Stop"
$PROD_REF = "xeqxxyamqyocjjgbgjaj"

if ($ConfirmProductionRef -ne $PROD_REF) {
    throw "Safety gate: -ConfirmProductionRef must equal $PROD_REF."
}

$supabase = Get-Command supabase -ErrorAction SilentlyContinue
if (-not $supabase) {
    Write-Output "Supabase CLI is not installed. Install it, then run 'supabase login' and 'supabase link --project-ref $PROD_REF'."
    exit 2
}

# Safety gate: never cross-connect staging and production. If a local link ref
# is present, it must equal the production ref before we dump.
$refFile = Join-Path (Get-Location) "supabase\.temp\project-ref"
if (Test-Path $refFile) {
    $linkedRef = (Get-Content $refFile -Raw).Trim()
    if ($linkedRef -and $linkedRef -ne $PROD_REF) {
        throw "Safety gate: local Supabase CLI is linked to a different project. Refusing to cross-connect."
    }
}

$exportDir = "C:\Users\respo\Vertex-Backups\db"
if (-not (Test-Path $exportDir)) { New-Item -ItemType Directory -Force -Path $exportDir | Out-Null }
$outFile = Join-Path $exportDir ("vertex-prod_" + (Get-Date -Format "yyyy-MM-dd_HH-mm-ss") + ".sql")

if ($DryRun) {
    Write-Output "DRYRUN: would export production ($PROD_REF) to $outFile"
    Write-Output "Prerequisites: 'supabase login' and 'supabase link --project-ref $PROD_REF'."
    exit 0
}

Write-Output "Exporting production ($PROD_REF) to $outFile ..."
& supabase db dump --linked -f $outFile
if ($LASTEXITCODE -ne 0) { throw "supabase db dump failed (exit $LASTEXITCODE)." }
if (-not (Test-Path $outFile)) { throw "Export file was not created." }

$size = (Get-Item $outFile).Length
if ($size -lt 10240) { throw "Export is suspiciously small ($size bytes); not accepting as a backup." }
$createTables = (Select-String -Path $outFile -Pattern 'CREATE TABLE' -SimpleMatch | Measure-Object).Count
if ($createTables -lt 5) { throw "Export contains only $createTables CREATE TABLE statements; not accepting as a backup." }
$hash = (Get-FileHash -Path $outFile -Algorithm SHA256).Hash

Write-Output "VERIFIED: $outFile"
Write-Output "Size: $size bytes | CREATE TABLE statements: $createTables | SHA256: $hash"
Write-Output "Store this file outside the repository and perform one restore drill into a disposable project."
