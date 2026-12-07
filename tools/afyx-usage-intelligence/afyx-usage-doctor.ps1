[CmdletBinding()]
param(
    [string[]]$Providers = @('codex', 'antigravity', 'claude'),
    [string]$CodexHome = $(if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }),
    [string]$StateDir = $(if ($env:AFYX_USAGE_STATE_DIR) { $env:AFYX_USAGE_STATE_DIR } else { '' }),
    [string]$HooksPath,
    [string]$SessionRoot,
    [string]$PricingPath,
    [switch]$Json,
    [ValidateRange(1, 99)] [int]$PowerShellMajor = $PSVersionTable.PSVersion.Major
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$Providers = @($Providers | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim().ToLowerInvariant() } | Where-Object { $_ })
if (-not $StateDir) { $StateDir = Join-Path $CodexHome 'tools' }
if (-not $PricingPath) {
    $neutralPricing = Join-Path $PSScriptRoot 'afyx-usage-pricing.json'
    $legacyPricing = Join-Path $PSScriptRoot 'codex-usage-pricing.json'
    $PricingPath = if (Test-Path -LiteralPath $neutralPricing -PathType Leaf) { $neutralPricing } else { $legacyPricing }
}

Import-Module (Join-Path $PSScriptRoot 'AfyxUsageIntelligence.psm1') -Force -ErrorAction Stop | Out-Null

$runtimeFiles = @(
    'AfyxUsageIntelligence.psm1',
    'afyx-usage-intelligence.ps1',
    'afyx-usage-doctor.ps1',
    'afyx-usage-pricing.json',
    'CodexUsage.psm1',
    'codex-usage-stop.ps1',
    'codex-usage-watch.ps1',
    'codex-usage-doctor.ps1',
    'codex-usage-pricing.json',
    'codex-usage-present.ps1'
)
$missingRuntime = @($runtimeFiles | Where-Object { -not (Test-Path -LiteralPath (Join-Path $PSScriptRoot $_) -PathType Leaf) })

$pricingValid = $false
try {
    if (Test-Path -LiteralPath $PricingPath -PathType Leaf) {
        $pDoc = Get-Content -Raw -LiteralPath $PricingPath | ConvertFrom-Json -Depth 20 -ErrorAction Stop
        $pricingValid = [bool]($pDoc.PSObject.Properties['unit_tokens'] -and $pDoc.PSObject.Properties['models'])
    }
} catch { }

$providerReports = @(Get-AfyxUniversalUsageReport -Providers $Providers -StateDir $StateDir -PricingPath $PricingPath)

$codexDoctorExit = $null
$codexDoctorRequired = ('codex' -in $Providers) -and $HooksPath
if ('codex' -in $Providers) {
    $legacyDoc = Join-Path $PSScriptRoot 'codex-usage-doctor.ps1'
    if (Test-Path -LiteralPath $legacyDoc -PathType Leaf) {
        $docArgs = @('-NoLogo', '-NoProfile', '-File', $legacyDoc, '-CodexHome', $CodexHome, '-PricingPath', $PricingPath, '-PowerShellMajor', "$PowerShellMajor")
        if ($HooksPath) { $docArgs += @('-HooksPath', $HooksPath) }
        if ($SessionRoot) { $docArgs += @('-SessionRoot', $SessionRoot) }
        if ($Json) {
            & pwsh @docArgs *>$null
            $codexDoctorExit = $LASTEXITCODE
        } else {
            & pwsh @docArgs
            $codexDoctorExit = $LASTEXITCODE
        }
    }
}

$ready = ($PowerShellMajor -ge 7) -and ($missingRuntime.Count -eq 0) -and $pricingValid -and (-not $codexDoctorRequired -or $codexDoctorExit -eq 0)
$summary = [ordered]@{
    product        = 'Afyx Usage Intelligence'
    contract       = 'afyx-usage/v1'
    powerShellOk   = ($PowerShellMajor -ge 7)
    runtimeFilesOk = ($missingRuntime.Count -eq 0)
    missingFiles   = $missingRuntime
    pricingValid   = $pricingValid
    pricingPath    = $PricingPath
    stateDir       = $StateDir
    codexDoctorExit = $codexDoctorExit
    providers      = $providerReports
    status         = if ($ready) { 'READY' } else { 'NOT_READY' }
}

if ($Json) {
    $summary | ConvertTo-Json -Depth 8
} else {
    Write-Host 'Afyx Usage Doctor'
    Write-Host ("Runtime files : {0}" -f $(if ($missingRuntime.Count -eq 0) { 'complete' } else { 'missing: ' + ($missingRuntime -join ', ') }))
    Write-Host ("Pricing table : {0} ({1})" -f $(if ($pricingValid) { 'valid' } else { 'invalid' }), $PricingPath)
    foreach ($pr in $providerReports) {
        Write-Host ("[{0}] {1} (Telemetry={2}, Billing=NOT_AVAILABLE)" -f $pr.Status, $pr.Provider, $(if ($pr.PSObject.Properties['TelemetryFormat'] -and $pr.TelemetryFormat) { $pr.TelemetryFormat } else { $pr.Status }))
    }
    Write-Host $summary.status
}
if ($ready) { exit 0 } else { exit 1 }