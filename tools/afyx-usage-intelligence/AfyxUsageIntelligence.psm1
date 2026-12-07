<#
.SYNOPSIS
    AFYX Usage Intelligence Module (Universal Multi-Provider Telemetry)
    Conforms to afyx-usage/v1 specification.

.DESCRIPTION
    Provides capability discovery and truthful normalized usage reporting across supported providers:
    - Codex CLI / VS Code
    - Antigravity IDE / CLI
    - Claude Code CLI / VS Code Extension

    Strict Truthful Telemetry Principles:
    - Exposes explicit separation of:
      1. Provider discovery
      2. Provider installation/availability
      3. Authentication/telemetry accessibility
      4. Active telemetry collection
      5. Presentation surface verification
      6. Actual provider billed cost vs API-equivalent estimated cost
    - Terminal presentation for Codex is VERIFIED; Chat Panel presentation is strictly NOT_VERIFIED.
    - Antigravity & Claude Code telemetry remain NOT_AVAILABLE unless authentic telemetry collection exists.
    - Never fabricates token counts, session IDs, or billing data.
    - Default OFF for automatic presentation unless explicitly opted in.
#>

Set-StrictMode -Version Latest

# Re-export and wrap Codex usage capabilities for backward compatibility
$scriptDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$codexModule = Join-Path $scriptDir 'CodexUsage.psm1'
if (Test-Path $codexModule) {
    Import-Module $codexModule -Force -ErrorAction SilentlyContinue | Out-Null
}

function Get-AfyxUserHome {
    if ($env:USERPROFILE) { return $env:USERPROFILE }
    if ($env:HOME) { return $env:HOME }
    return [Environment]::GetFolderPath('UserProfile')
}

function Get-AfyxProviderStatus {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $true)]
        [ValidateSet('codex', 'antigravity', 'claude')][string]$Provider
    )

    $userHome = Get-AfyxUserHome
    switch ($Provider) {
        'codex' {
            $codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $userHome '.codex' }
            $hasHome = Test-Path $codexHome
            $hasSessions = Test-Path (Join-Path $codexHome 'sessions')
            $hasCommand = [bool](Get-Command 'codex' -ErrorAction SilentlyContinue)

            return [pscustomobject]@{
                Provider                    = 'codex'
                DiscoveryStatus             = 'DISCOVERED'
                InstallationStatus          = if ($hasHome -or $hasCommand) { 'INSTALLED' } else { 'NOT_INSTALLED' }
                AuthenticationStatus        = 'UNKNOWN'
                TelemetryStatus             = if ($hasSessions) { 'OK' } elseif ($hasHome) { 'NO_SESSIONS' } else { 'NOT_AVAILABLE' }
                SupportedMetadata           = @('inputTokens', 'outputTokens', 'cachedInputTokens', 'cacheWriteInputTokens', 'reasoningTokens')
                ActualBilledCostAvailable   = $false
                EstimatedCostSupported      = $true
                PresentationSurfaces        = [pscustomobject]@{
                    Terminal  = 'VERIFIED'
                    ChatPanel = 'NOT_VERIFIED'
                }
                VerificationEvidence        = 'Terminal presentation verified via local CLI/tasks; Chat Panel rendering remains NOT_VERIFIED pending real-host evidence. Session history alone does not verify active authentication.'
            }
        }
        'antigravity' {
            $agyHome = Join-Path $userHome '.gemini\antigravity'
            $hasAgy = Test-Path $agyHome
            $hasCommand = [bool](Get-Command 'agy' -ErrorAction SilentlyContinue) -or [bool](Get-Command 'antigravity' -ErrorAction SilentlyContinue)

            return [pscustomobject]@{
                Provider                    = 'antigravity'
                DiscoveryStatus             = if ($hasAgy -or $hasCommand) { 'DISCOVERED' } else { 'NOT_DISCOVERED' }
                InstallationStatus          = if ($hasAgy -or $hasCommand) { 'INSTALLED' } else { 'NOT_INSTALLED' }
                AuthenticationStatus        = 'UNKNOWN'
                TelemetryStatus             = 'NOT_AVAILABLE'
                Reason                      = 'PROVIDER_TELEMETRY_UNCONFIGURED'
                SupportedMetadata           = @('inputTokens', 'outputTokens')
                ActualBilledCostAvailable   = $false
                EstimatedCostSupported      = $false
                PresentationSurfaces        = [pscustomobject]@{
                    Terminal  = 'NOT_VERIFIED'
                    ChatPanel = 'UNSUPPORTED'
                }
                VerificationEvidence        = 'Antigravity discovery supported; actual live telemetry remains NOT_AVAILABLE without active provider collector.'
            }
        }
        'claude' {
            $claudeHome = Join-Path $userHome '.claude'
            $hasClaude = Test-Path $claudeHome
            $hasCommand = [bool](Get-Command 'claude' -ErrorAction SilentlyContinue)

            return [pscustomobject]@{
                Provider                    = 'claude'
                DiscoveryStatus             = if ($hasClaude -or $hasCommand) { 'DISCOVERED' } else { 'NOT_DISCOVERED' }
                InstallationStatus          = if ($hasClaude -or $hasCommand) { 'INSTALLED' } else { 'NOT_INSTALLED' }
                AuthenticationStatus        = 'UNKNOWN'
                TelemetryStatus             = 'NOT_AVAILABLE'
                Reason                      = 'PROVIDER_TELEMETRY_UNCONFIGURED'
                SupportedMetadata           = @('inputTokens', 'outputTokens')
                ActualBilledCostAvailable   = $false
                EstimatedCostSupported      = $false
                PresentationSurfaces        = [pscustomobject]@{
                    Terminal  = 'NOT_VERIFIED'
                    ChatPanel = 'UNSUPPORTED'
                }
                VerificationEvidence        = 'Claude Code discovery supported; actual live telemetry remains NOT_AVAILABLE without active provider collector.'
            }
        }
    }
}

function Resolve-AfyxUsageSnapshotPath {
    param([string]$CodexHome, [string]$StateDir)

    $candidates = [System.Collections.Generic.List[string]]::new()
    if ($env:AFYX_USAGE_LATEST_PATH) { $candidates.Add($env:AFYX_USAGE_LATEST_PATH) }
    $effectiveState = if ($StateDir) { $StateDir } elseif ($env:AFYX_USAGE_STATE_DIR) { $env:AFYX_USAGE_STATE_DIR } else { Join-Path $CodexHome 'tools' }
    $candidates.Add((Join-Path $effectiveState 'afyx-usage-latest.json'))
    $candidates.Add((Join-Path $CodexHome 'tools\codex-usage-latest.json'))

    foreach ($cand in $candidates) {
        if ($cand -and (Test-Path -LiteralPath $cand -PathType Leaf)) {
            return $cand
        }
    }
    return $candidates[1]
}

function Invoke-AfyxTaskOutcomeSummary {
    param([object[]]$TaskOutcomes, [string]$TaskOutcomesPath)

    $items = [System.Collections.Generic.List[object]]::new()
    if ($TaskOutcomes) {
        foreach ($t in $TaskOutcomes) { if ($null -ne $t) { $items.Add($t) } }
    }
    if ($TaskOutcomesPath -and (Test-Path -LiteralPath $TaskOutcomesPath -PathType Leaf)) {
        try {
            $raw = Get-Content -LiteralPath $TaskOutcomesPath -Raw -ErrorAction Stop | ConvertFrom-Json -Depth 16
            if ($raw -is [System.Array]) {
                foreach ($t in $raw) { if ($null -ne $t) { $items.Add($t) } }
            } elseif ($null -ne $raw) {
                $items.Add($raw)
            }
        } catch {
            return [pscustomobject]@{ status = 'PARSE_ERROR'; measurementHonesty = 'NOT_MEASURED' }
        }
    }
    if ($items.Count -eq 0) {
        return [pscustomobject]@{ status = 'NOT_MEASURED'; tasksTotal = 0; measurementHonesty = 'NOT_MEASURED' }
    }
    $node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $usageJs = Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'afyx-context\src\usage.js'
    if (-not $node -or -not (Test-Path -LiteralPath $usageJs -PathType Leaf)) {
        return [pscustomobject]@{ status = 'NOT_MEASURED'; tasksTotal = $items.Count; measurementHonesty = 'NOT_MEASURED' }
    }
    $payloadJson = ($items.ToArray() | ConvertTo-Json -Compress -Depth 8)
    if ($items.Count -eq 1 -and -not $payloadJson.StartsWith('[')) { $payloadJson = "[$payloadJson]" }
    $script = "import { pathToFileURL } from 'node:url'; import { createUsageAnalytics } from pathToFileURL(process.argv[1]).href; const a = createUsageAnalytics(); const arr = JSON.parse(process.argv[2]); for (const t of arr) a.recordTaskOutcome(t); console.log(JSON.stringify(a.summarizeTasks()));"
    try {
        $out = & $node.Source --input-type=module -e $script $usageJs $payloadJson 2>$null
        if ($LASTEXITCODE -eq 0 -and $out) { return ($out | ConvertFrom-Json -Depth 12) }
    } catch { }
    return [pscustomobject]@{ status = 'NOT_MEASURED'; tasksTotal = $items.Count; measurementHonesty = 'NOT_MEASURED' }
}

function Get-AfyxUniversalUsageReport {
    [CmdletBinding()]
    param(
        [string[]]$Providers = @('codex', 'antigravity', 'claude'),
        [switch]$IncludeEstimates = $false,
        [switch]$CollectLocalProviders,
        [string]$ClaudeProjectsRoot,
        [string]$GeminiSessionRoot,
        [string]$StateDir = '',
        [string]$PricingPath = '',
        [object[]]$TaskOutcomes,
        [string]$TaskOutcomesPath = ''
    )

    $taskSummary = Invoke-AfyxTaskOutcomeSummary -TaskOutcomes $TaskOutcomes -TaskOutcomesPath $TaskOutcomesPath
    $reports = [System.Collections.Generic.List[object]]::new()

    foreach ($prov in $Providers) {
        if ($CollectLocalProviders -and $prov -in @('claude', 'antigravity')) {
            $local = $null
            $reason = 'CONTEXT_CLI_UNAVAILABLE'
            $node = Get-Command node -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
            $context = if ($env:AFYX_CONTEXT_RUNTIME_ROOT) { $env:AFYX_CONTEXT_RUNTIME_ROOT }
                else { Join-Path (Get-AfyxUserHome) '.afyx/context' }
            $cli = Join-Path $context 'current/dist/cli.js'
            if ($node -and (Test-Path -LiteralPath $cli -PathType Leaf)) {
                $arguments = @($cli, 'usage', '--provider', $prov, '--authorized', 'yes')
                if ($prov -eq 'claude' -and $ClaudeProjectsRoot) { $arguments += @('--provider-root', $ClaudeProjectsRoot) }
                if ($prov -eq 'antigravity' -and $GeminiSessionRoot) {
                    $arguments += @('--provider-root', $GeminiSessionRoot, '--format', 'gemini-cli-chat/v1')
                }
                try {
                    $output = & $node.Source @arguments 2>$null
                    if ($LASTEXITCODE -eq 0) { $local = $output | ConvertFrom-Json }
                } catch { $local = $null }
                if (-not $local) { $reason = 'COLLECTOR_UNAVAILABLE' }
            }
            $reports.Add([pscustomobject]@{
                Contract                   = 'afyx-usage/v1'
                Provider                   = $prov
                Status                     = if ($local) { $local.status } else { 'NOT_AVAILABLE' }
                Reason                     = if ($local) { $local.reason } else { $reason }
                TelemetryFormat            = if ($prov -eq 'claude' -and $local) { 'claude-jsonl/v1' } elseif ($prov -eq 'antigravity' -and $GeminiSessionRoot -and $local) { 'gemini-cli-chat/v1' } else { 'NOT_AVAILABLE' }
                AntigravityNativeTelemetry = if ($prov -eq 'antigravity') { 'NOT_AVAILABLE' } else { $null }
                ObservedTokens             = if ($local -and $local.PSObject.Properties['totals'] -and $local.totals) { $local.totals } else { $null }
                ActualBilledCostUsd        = $null
                EstimatedApiCostUsd        = $null
                CostKind                   = 'UNAVAILABLE'
                PresentationSurfaces       = @('Terminal')
                LocalEvidence              = $local
                TaskAttribution            = $taskSummary
            })
            continue
        }
        $status = Get-AfyxProviderStatus -Provider $prov
        if ($prov -eq 'codex' -and $status.InstallationStatus -eq 'INSTALLED') {
            $codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path (Get-AfyxUserHome) '.codex' }
            $latestPath = Resolve-AfyxUsageSnapshotPath -CodexHome $codexHome -StateDir $StateDir
            $latestData = $null
            $reportStatus = $status.TelemetryStatus
            $reportReason = $null
            if (Test-Path -LiteralPath $latestPath -PathType Leaf) {
                try {
                    $latestData = Get-Content -LiteralPath $latestPath -Raw | ConvertFrom-Json -ErrorAction Stop
                    if ($null -eq $latestData) {
                        $reportStatus = 'PARTIAL'
                        $reportReason = 'EMPTY_LATEST_SNAPSHOT'
                    }
                } catch {
                    $latestData = $null
                    $reportStatus = 'PARTIAL'
                    $reportReason = 'CORRUPT_LATEST_SNAPSHOT'
                }
            } elseif ($reportStatus -eq 'OK') {
                $reportStatus = 'PARTIAL'
                $reportReason = 'NO_LATEST_SNAPSHOT'
            }

            $reports.Add([pscustomobject]@{
                Contract               = 'afyx-usage/v1'
                Provider               = 'codex'
                Status                 = $reportStatus
                Reason                 = $reportReason
                TelemetryFormat        = 'codex-rollout/v1'
                SnapshotSource         = $latestPath
                ObservedTokens         = if ($latestData) {
                    [pscustomobject]@{
                        InputTokens  = if ($latestData.PSObject.Properties['input_tokens']) { $latestData.input_tokens } else { $null }
                        OutputTokens = if ($latestData.PSObject.Properties['output_tokens']) { $latestData.output_tokens } else { $null }
                        TotalTokens  = if ($latestData.PSObject.Properties['total_tokens']) { $latestData.total_tokens } else { $null }
                    }
                } else { $null }
                AntigravityNativeTelemetry = $null
                ActualBilledCostUsd    = $null # ACTUAL_PROVIDER_BILLED_COST is strictly NOT_AVAILABLE
                EstimatedApiCostUsd    = if ($IncludeEstimates -and $latestData -and $latestData.PSObject.Properties['api_equivalent_cost']) { $latestData.api_equivalent_cost } else { $null }
                CostKind               = if ($IncludeEstimates -and $latestData) { 'API_EQUIVALENT_ESTIMATE' } else { 'UNAVAILABLE' }
                PresentationSurfaces   = $status.PresentationSurfaces
                TaskAttribution        = $taskSummary
            })
        } else {
            $reports.Add([pscustomobject]@{
                Contract                   = 'afyx-usage/v1'
                Provider                   = $prov
                Status                     = $status.TelemetryStatus
                Reason                     = if ($status.PSObject.Properties['Reason']) { $status.Reason } else { $null }
                TelemetryFormat            = 'NOT_AVAILABLE'
                AntigravityNativeTelemetry = if ($prov -eq 'antigravity') { 'NOT_AVAILABLE' } else { $null }
                ObservedTokens             = $null
                ActualBilledCostUsd        = $null
                EstimatedApiCostUsd        = $null
                CostKind                   = 'UNAVAILABLE'
                PresentationSurfaces       = $status.PresentationSurfaces
                TaskAttribution            = $taskSummary
            })
        }
    }

    return $reports.ToArray()
}

function Invoke-AfyxUsagePresentation {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory = $false)]
        [ValidateSet('Terminal', 'ChatPanel')][string]$Surface = 'Terminal',
        [switch]$OptIn = $false
    )

    if (-not $OptIn) {
        Write-Verbose "Usage presentation is opt-in by default; skipping automatic display."
        return [pscustomobject]@{
            Status  = 'OPT_IN_REQUIRED'
            Message = 'Usage presentation requires explicit opt-in.'
        }
    }

    if ($Surface -eq 'ChatPanel') {
        return [pscustomobject]@{
            Status  = 'NOT_VERIFIED'
            Message = 'Chat Panel usage rendering is not verified for current host environment; falling back to Terminal.'
            Surface = 'ChatPanel'
        }
    }

    # Execute verified terminal presentation
    $codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path (Get-AfyxUserHome) '.codex' }
    $presentScript = Join-Path $codexHome 'tools\codex-usage-present.ps1'
    if (Test-Path $presentScript) {
        & $presentScript
        return [pscustomobject]@{
            Status  = 'PRESENTED'
            Surface = 'Terminal'
        }
    } else {
        return [pscustomobject]@{
            Status  = 'TOOL_NOT_FOUND'
            Surface = 'Terminal'
            Message = "Presentation script not found at $presentScript"
        }
    }
}

Export-ModuleMember -Function @(
    'Get-AfyxProviderStatus',
    'Get-AfyxUniversalUsageReport',
    'Invoke-AfyxUsagePresentation'
)
