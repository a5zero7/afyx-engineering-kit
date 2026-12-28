[CmdletBinding()]
param(
    [string[]]$Providers = @('codex', 'antigravity', 'claude'),
    [switch]$IncludeEstimates,
    [switch]$Json,
    [switch]$CollectLocalProviders,
    [string]$ClaudeProjectsRoot,
    [string]$GeminiSessionRoot,
    [string]$StateDir = '',
    [string]$PricingPath = '',
    [string]$TaskOutcomesPath = ''
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$Providers = @($Providers | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim().ToLowerInvariant() } | Where-Object { $_ })
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)

$modulePath = Join-Path $PSScriptRoot 'AfyxUsageIntelligence.psm1'
Import-Module $modulePath -Force -ErrorAction Stop | Out-Null

$report = Get-AfyxUniversalUsageReport -Providers $Providers -IncludeEstimates:$IncludeEstimates `
    -CollectLocalProviders:$CollectLocalProviders -ClaudeProjectsRoot $ClaudeProjectsRoot -GeminiSessionRoot $GeminiSessionRoot `
    -StateDir $StateDir -PricingPath $PricingPath -TaskOutcomesPath $TaskOutcomesPath

if ($Json) {
    $report | ConvertTo-Json -Depth 8
} else {
    # Colour is decoration only: every fact is in the text, and NO_COLOR or a redirect removes the colour.
    $plain = [bool]$env:NO_COLOR -or [bool]$env:AFYX_PLAIN_OUTPUT -or [Console]::IsOutputRedirected
    function Write-UsageLine {
        param([string]$Text = '', [string]$Color = '')
        if ($plain -or -not $Color) { Write-Host $Text } else { Write-Host $Text -ForegroundColor $Color }
    }
    Write-UsageLine 'Afyx Usage Intelligence' Cyan
    foreach ($r in $report) {
        Write-UsageLine
        $name = switch ([string]$r.Provider) { 'codex' { 'Codex' } 'claude' { 'Claude Code' } 'antigravity' { 'Antigravity' } default { [string]$r.Provider } }
        Write-UsageLine "$name  [$($r.Status)]" Cyan
        if ($r.Reason) { Write-UsageLine "  $($r.Reason)" DarkGray }
        if ($r.PSObject.Properties['LocalEvidence'] -and $r.LocalEvidence.activity) {
            Write-UsageLine "  Observed sessions        $($r.LocalEvidence.activity.sessions)"
            Write-UsageLine "  Recorded model messages  $($r.LocalEvidence.activity.modelMessages)"
            Write-UsageLine "  Measured usage events    $($r.LocalEvidence.count)"
        }
        if ($r.ObservedTokens) {
            Write-UsageLine "  Input tokens             $($r.ObservedTokens.InputTokens)"
            Write-UsageLine "  Output tokens            $($r.ObservedTokens.OutputTokens)"
            Write-UsageLine "  Total tokens             $($r.ObservedTokens.TotalTokens)"
        }
        Write-UsageLine '  Billed cost              NOT_AVAILABLE'
        if ($IncludeEstimates -and $null -ne $r.EstimatedApiCostUsd) {
            Write-UsageLine "  Estimated API cost       `$$($r.EstimatedApiCostUsd)"
        }
    }
}
