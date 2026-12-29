[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$SkillsRoot = (Join-Path $env:USERPROFILE '.agents\skills'),
    [Alias('Component')][string[]]$SelectedComponent = @(),
    [switch]$RemovePromptMaster,
    [switch]$RemoveUsageTracker,
    [switch]$RemoveAfyxGraph,
    [switch]$RemoveAfyxContext,
    [switch]$RemoveAfyxForge,
    [switch]$RemoveHostBridge,
    [switch]$RemoveProviderConfiguration,
    [switch]$All,
    [switch]$PurgeBackups,
    [switch]$PruneBackups,
    [switch]$NonInteractive,
    [string[]]$Provider = @('codex'),
    [ValidateSet('global', 'workspace')][string]$ProviderScope = 'global',
    [string]$WorkspaceRoot = (Get-Location).Path,
    [string]$GeminiHome = $(if ($env:AFYX_GEMINI_HOME) { $env:AFYX_GEMINI_HOME } else { Join-Path $env:USERPROFILE '.gemini' }),
    [string]$ClaudeHome = $(if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $env:USERPROFILE '.claude' }),
    [string]$ClaudeConfigDir = $(if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { '' }),
    [string]$GraphRuntimeRoot = $(if ($env:AFYX_GRAPH_RUNTIME_ROOT) { $env:AFYX_GRAPH_RUNTIME_ROOT } else { Join-Path (Join-Path $env:USERPROFILE '.afyx') 'graph' }),
    [string]$ContextRuntimeRoot = $(if ($env:AFYX_CONTEXT_RUNTIME_ROOT) { $env:AFYX_CONTEXT_RUNTIME_ROOT } else { Join-Path $env:USERPROFILE '.afyx\context' }),
    [string]$ForgeRuntimeRoot = $(if ($env:AFYX_FORGE_RUNTIME_ROOT) { $env:AFYX_FORGE_RUNTIME_ROOT } else { Join-Path $env:USERPROFILE '.afyx\forge' }),
    [string]$AfyxInstallRoot = $(if ($env:AFYX_INSTALL_ROOT) { $env:AFYX_INSTALL_ROOT } else { Join-Path $env:USERPROFILE '.afyx' }),
    [string]$HostBridgeRuntimeRoot = $(if ($env:AFYX_HOST_BRIDGE_RUNTIME_ROOT) { $env:AFYX_HOST_BRIDGE_RUNTIME_ROOT } else { Join-Path $env:USERPROFILE '.afyx\host-bridge' })
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$SelectedComponent = @($SelectedComponent | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
$Provider = @($Provider | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
# -All without an explicit -Provider removes AFYX-owned entries from every provider;
# providers with nothing owned report UNAVAILABLE and are left untouched.
if ($All -and -not $PSBoundParameters.ContainsKey('Provider')) {
    $Provider = @('codex', 'antigravity', 'claude')
    if ($ProviderScope -eq 'global') { $Provider += 'claude-desktop' }
}
if ('claude-desktop' -in $Provider -and $ProviderScope -ne 'global') { throw 'Claude Desktop requires global scope.' }
$codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }

$kitPkgVersion = (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'package.json') -Encoding utf8 | ConvertFrom-Json).version
Write-Host "AFYX Engineering Kit v$kitPkgVersion — Windows uninstaller (PowerShell)"
if ($All) {
    $RemoveProviderConfiguration = $true
    $RemoveUsageTracker = $true
    $RemoveAfyxGraph = $true
    $RemoveAfyxContext = $true
    $RemoveAfyxForge = $true
    $RemoveHostBridge = $true
}
Import-Module (Join-Path $PSScriptRoot 'scripts\lib\AfyxSkillLifecycle.psm1') -Force -DisableNameChecking
$skillRoots = Get-AfyxSkillRoots -Provider $Provider -ProviderScope $ProviderScope -SkillsRoot $(if ($PSBoundParameters.ContainsKey('SkillsRoot')) { $SkillsRoot }) -CodexHome $codexHome -WorkspaceRoot $WorkspaceRoot `
    -GeminiHome $GeminiHome -ClaudeHome $ClaudeHome -AfyxInstallRoot $AfyxInstallRoot -Uninstall
$providerSkillRoots = @($skillRoots.Roots)
if (-not $PSBoundParameters.ContainsKey('SkillsRoot') -and $providerSkillRoots.Count) { $SkillsRoot = $providerSkillRoots[0] }
$primarySkillsPath = [System.IO.Path]::GetFullPath($SkillsRoot)
$additionalSkillRoots = @($providerSkillRoots |
    Where-Object { [System.IO.Path]::GetFullPath($_) -ne $primarySkillsPath } |
    Select-Object -Unique)

# One component truth: scripts/components.json. Only Afyx-owned skills are removable.
Import-Module (Join-Path $PSScriptRoot 'scripts\lib\AfyxComponents.psm1') -Force
Import-Module (Join-Path $PSScriptRoot 'scripts\lib\AfyxTerminal.psm1') -Force
$providerIds = @(Get-AfyxProviderRegistry | ForEach-Object { [string]$_.provider })
$unknownProviders = @($Provider | Where-Object { $_ -notin $providerIds })
if ($unknownProviders.Count) { throw "Unknown provider(s): $($unknownProviders -join ', ')" }
$componentContext = New-AfyxComponentContext -SkillsRoot $SkillsRoot -GraphRoot $GraphRuntimeRoot -ContextRoot $ContextRuntimeRoot -ForgeRoot $ForgeRuntimeRoot
$contract = @(Get-AfyxComponentContract)
if ($RemovePromptMaster) {
    throw "Component 'prompt-master' is retired from Afyx Kit and remains externally/user managed; no changes were made."
}
$SelectedComponent = @($SelectedComponent | ForEach-Object {
    switch ($_) {
        'efficient-coding' { 'afyx-efficient-coding' }
        'odoo-engineering' { 'afyx-odoo-engineering' }
        default { $_ }
    }
})
foreach ($id in $SelectedComponent) {
    if ($id -in @('prompt-master', 'headroom')) {
        throw "Component '$id' is retired from Afyx Kit and remains externally/user managed; no changes were made."
    }
    $selected = @($contract | Where-Object { $_.id -eq $id -and $_.type -eq 'skill' -and $_.ownership -eq 'afyx' })
    if ($selected.Count -ne 1) { throw "Unknown or non-removable Afyx skill component: $id" }
}
$targets = @()
foreach ($component in $contract) {
    if ($component.type -ne 'skill') { continue }
    $selectedAfyx = $component.ownership -eq 'afyx' -and ($SelectedComponent.Count -eq 0 -or [string]$component.id -in $SelectedComponent)
    if ($selectedAfyx) {
        $targets += [pscustomobject]@{
            Component = [string]$component.id
            Owner = [string]$component.ownership
            Target = Get-AfyxComponentRoot -Component $component -Context $componentContext
        }
    }
}

if ($PurgeBackups -and $PruneBackups) { throw 'Choose either -PurgeBackups or -PruneBackups.' }
if ($PurgeBackups -and -not $WhatIfPreference -and -not $NonInteractive -and $env:AFYX_NONINTERACTIVE -ne '1') {
    if ([Console]::IsInputRedirected) { throw 'Use -NonInteractive to authorize backup purge without a terminal.' }
    if (-not $PSCmdlet.ShouldContinue('Remove all completed, verified AFYX backups in scope?', 'Backup purge')) { return }
}
if ($PurgeBackups -or $PruneBackups) { Assert-AfyxBackupPurgeRoot }
if ($skillRoots.Kept) {
    Write-Host "AFYX skills in $($skillRoots.Kept): kept for $($skillRoots.Hosts -join ' and '). To remove them too, uninstall with -Provider $((@($Provider) + @($skillRoots.Hosts)) -join ',')."
    if (-not $providerSkillRoots.Count) { $targets = @() }
}
$plannedSkills = @($targets | Where-Object { Test-Path -LiteralPath $_.Target }).Count
foreach ($entry in $targets) {
    Remove-AfyxSkillSafely -SkillsRoot $SkillsRoot -Component $entry.Component -Target $entry.Target -ExpectedOwner $entry.Owner -Confirm:$false -WhatIf:$WhatIfPreference
}
foreach ($additionalRoot in $additionalSkillRoots) {
    foreach ($component in $contract | Where-Object { $_.type -eq 'skill' -and $_.ownership -eq 'afyx' }) {
        if ($SelectedComponent.Count -and [string]$component.id -notin $SelectedComponent) { continue }
        $target = Join-Path $additionalRoot ([string]$component.install_path)
        if (Test-Path -LiteralPath $target) { $plannedSkills++ }
        Remove-AfyxSkillSafely -SkillsRoot $additionalRoot -Component ([string]$component.id) -Target $target -ExpectedOwner ([string]$component.ownership) -Confirm:$false -WhatIf:$WhatIfPreference
    }
}

if ($RemoveUsageTracker) {
    $trackerInstaller = Join-Path $PSScriptRoot 'scripts\install-codex-usage-tracker.ps1'
    & $trackerInstaller -Uninstall -Confirm:$false -WhatIf:$WhatIfPreference
    if (-not $?) { throw 'Codex Usage Tracking removal failed.' }
}

$graphRoot = $componentContext.GraphRoot
$codexRemovalBlocked = $false
$providerRemovalBlocked = $false
$providerBlockedDetail = @()
if ($RemoveProviderConfiguration) {
    $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
    $codexHost = Get-AfyxCodexHost
    $codexCommand = if ($codexHost.State -eq 'CLI_READY') { [pscustomobject]@{ Source = $codexHost.Path } } else { $null }
    $claudeCommand = (Get-Command claude -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1)
    $claudeVsCodeDetected = $false
    if ($nodeCommand) {
        try {
            $claudeHostJson = (& $nodeCommand.Source (Join-Path $PSScriptRoot 'scripts\afyx-provider-inventory.mjs') '--claude-host' 2>$null) -join ''
            if ($LASTEXITCODE -eq 0 -and $claudeHostJson) {
                $claudeHostObj = $claudeHostJson | ConvertFrom-Json -ErrorAction Stop
                if ($claudeHostObj.cliPath) { $claudeCommand = [pscustomobject]@{ Source = [string]$claudeHostObj.cliPath } }
                $claudeVsCodeDetected = [bool]($claudeHostObj.extensionPresent -or $claudeHostObj.desktopCodeConfigured)
            }
        } catch { }
    }
    if (-not $claudeVsCodeDetected -and -not $nodeCommand) {
        $claudeVsCodeDetected = [bool](Get-ChildItem -Path (Join-Path $env:USERPROFILE '.vscode\extensions\anthropic.claude-code-*') -Directory -ErrorAction SilentlyContinue | Select-Object -First 1)
    }
    $installedEntry = Join-Path $graphRoot 'current\lib\dist\bin\afyx-graph.js'
    if (-not $nodeCommand) { throw 'Node.js is required to remove owned provider entries.' }
    $codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }
    $codexConfigFile = Join-Path $codexHome 'config.toml'
    $codexHasAfyxEntries = (Test-Path -LiteralPath $codexConfigFile -PathType Leaf) -and ((Get-Content -Raw -LiteralPath $codexConfigFile -ErrorAction SilentlyContinue) -match '\[mcp_servers\.(?:afyx_graph|afyx_workflow)\]')
    $effectiveRemoveProviders = @($Provider)
    $codexRemovalBlocked = $false
    if ('codex' -in $Provider -and -not $codexCommand) {
        if (-not $codexHasAfyxEntries) {
            Write-Host "Codex MCP: skipped (Codex CLI unavailable and no AFYX Codex MCP entries found in $codexConfigFile)."
            $effectiveRemoveProviders = @($Provider | Where-Object { $_ -ne 'codex' })
        } else {
            Write-Warning "Codex CLI is unavailable; owned AFYX MCP entries in $codexConfigFile were preserved untouched for safety and require Codex CLI or manual removal."
            $effectiveRemoveProviders = @($Provider | Where-Object { $_ -ne 'codex' })
            $codexRemovalBlocked = $true
        }
    }
    if ($effectiveRemoveProviders.Count) {
        $arguments = @((Join-Path $PSScriptRoot 'scripts\afyx-provider-integration.mjs'), '--providers', ($effectiveRemoveProviders -join ','), '--scope', $ProviderScope,
            '--workspace-root', $WorkspaceRoot, '--gemini-home', $GeminiHome, '--codex-home', $codexHome, '--node', $nodeCommand.Source,
            '--entry', $installedEntry, '--uninstall')
        if ($codexCommand) { $arguments += @('--codex', $codexCommand.Source) }
        if ($claudeCommand) { $arguments += @('--claude', $claudeCommand.Source) }
        elseif ($claudeVsCodeDetected) { $arguments += @('--claude-extension') }
        if ($ClaudeConfigDir) { $arguments += @('--claude-config-dir', $ClaudeConfigDir) }
        if (-not $WhatIfPreference) { $arguments += '--apply' }
        if ($WhatIfPreference) { Write-Host "WhatIf: would remove only Afyx-owned provider MCP entries at $ProviderScope scope" }
        else {
            $providerJson = (& $nodeCommand.Source @arguments) -join ''
            $providerResult = $providerJson | ConvertFrom-AfyxJson -Depth 20
            Write-Host "Provider removal: $($providerResult.status)"
            if ($LASTEXITCODE -ne 0 -or $providerResult.status -in @('BLOCKED', 'PARTIAL')) {
                if ($All) {
                    $providerRemovalBlocked = $true
                    $providerBlockedDetail += "provider=$($providerResult.status)"
                    Write-Warning "PARTIAL: provider removal blocked/partial ($($providerResult.status)); continuing core runtime and unblocked provider cleanup."
                } else {
                    throw "Provider removal failed: $providerJson"
                }
            }
        }
    }

    $workflowProviders = @($effectiveRemoveProviders | Where-Object {
        ($_ -eq 'antigravity') -or
        ($_ -in @('claude', 'claude-desktop')) -or
        ($_ -eq 'codex' -and $ProviderScope -eq 'global')
    })
    if ($workflowProviders.Count) {
        $hostBridgeEntry = Join-Path $HostBridgeRuntimeRoot 'current\afyx-host-bridge.mjs'
        $wfArguments = @((Join-Path $PSScriptRoot 'scripts\afyx-provider-integration.mjs'), '--providers', ($workflowProviders -join ','), '--scope', $ProviderScope,
            '--workspace-root', $WorkspaceRoot, '--gemini-home', $GeminiHome, '--codex-home', $codexHome, '--node', $nodeCommand.Source,
            '--entry', $hostBridgeEntry, '--server', 'afyx_workflow', '--mode', 'workflow', '--tool', 'afyx_workflow',
            '--install-root', $AfyxInstallRoot, '--authorize', 'afyx-graph,afyx-context', '--uninstall')
        if ($codexCommand) { $wfArguments += @('--codex', $codexCommand.Source) }
        if ($claudeCommand) { $wfArguments += @('--claude', $claudeCommand.Source) }
        elseif ($claudeVsCodeDetected) { $wfArguments += @('--claude-extension') }
        if ($ClaudeConfigDir) { $wfArguments += @('--claude-config-dir', $ClaudeConfigDir) }
        if (-not $WhatIfPreference) { $wfArguments += '--apply' }
        if (-not $WhatIfPreference) {
            $wfJson = (& $nodeCommand.Source @wfArguments) -join ''
            $wfResult = $wfJson | ConvertFrom-AfyxJson -Depth 20
            if ($LASTEXITCODE -ne 0 -or $wfResult.status -in @('BLOCKED', 'PARTIAL')) {
                if ($All) {
                    $providerRemovalBlocked = $true
                    $providerBlockedDetail += "workflow=$($wfResult.status)"
                    Write-Warning "PARTIAL: host bridge provider removal blocked/partial ($($wfResult.status)); continuing core runtime cleanup."
                } else {
                    throw "Host bridge provider removal failed: $wfJson"
                }
            }
        }
    }
    if (-not $All -and $codexRemovalBlocked -and $effectiveRemoveProviders.Count -eq 0) {
        throw "Codex MCP removal requires a native Codex CLI because AFYX entries remain in $codexConfigFile. $($codexHost.Detail)"
    }
}
if (Test-Path -LiteralPath $graphRoot) {
    $removeGraph = $RemoveAfyxGraph
    if (-not $removeGraph -and -not $WhatIfPreference -and -not $env:CI -and -not [Console]::IsInputRedirected) {
        do { $answer = (Read-Host 'Afyx Graph detected. Remove Afyx Graph? [Y/N] [N]').Trim() } until ($answer -match '(?i)^(|y|yes|n|no)$')
        $removeGraph = $answer -match '(?i)^(y|yes)$'
    }
    if ($removeGraph) {
        & (Join-Path $PSScriptRoot 'scripts\install-afyx-graph.ps1') -Uninstall -RuntimeRoot $graphRoot -Confirm:$false -WhatIf:$WhatIfPreference
        if (-not $?) { throw 'Afyx Graph removal failed.' }
    } else { Write-Host 'Afyx Graph: kept' }
}

# Removing a host's whole configuration also removes the Context and Forge companion skills there.
# The host would otherwise keep loading their descriptions in every session; the runtimes stay.
$removeCompanions = $RemoveProviderConfiguration -and -not $SelectedComponent.Count
if ($RemoveAfyxContext -or $removeCompanions) {
    # Remove only ownership-verified ACE companions for selected providers.
    # A foreign or user-modified skill is never adopted or deleted implicitly.
    # Without the runtime the companion is useless to every host, so a kept folder loses it too.
    foreach ($root in @($providerSkillRoots) + @(if ($RemoveAfyxContext -and $skillRoots.Kept) { $skillRoots.Kept })) {
        $target = Join-Path $root 'afyx-context'
        Remove-AfyxSkillSafely -SkillsRoot $root -Component 'afyx-context' -Target $target -ExpectedOwner 'afyx' -Confirm:$false -WhatIf:$WhatIfPreference
    }
}
if ($RemoveAfyxContext) {
    & (Join-Path $PSScriptRoot 'scripts\install-afyx-context.ps1') -RuntimeRoot $ContextRuntimeRoot -Uninstall -Confirm:$false -WhatIf:$WhatIfPreference
    if (-not $?) { throw 'Afyx Context removal failed.' }
} elseif (Test-Path -LiteralPath $ContextRuntimeRoot) { Write-Host 'Afyx Context Engine: kept' }

if ($RemoveAfyxForge -or $removeCompanions) {
    foreach ($root in @($providerSkillRoots) + @(if ($RemoveAfyxForge -and $skillRoots.Kept) { $skillRoots.Kept })) {
        $target = Join-Path $root 'afyx-forge'
        Remove-AfyxSkillSafely -SkillsRoot $root -Component 'afyx-forge' -Target $target -ExpectedOwner 'afyx' -Confirm:$false -WhatIf:$WhatIfPreference
    }
}
if ($RemoveAfyxForge) {
    & (Join-Path $PSScriptRoot 'scripts\install-afyx-forge.ps1') -RuntimeRoot $ForgeRuntimeRoot -Uninstall -Confirm:$false -WhatIf:$WhatIfPreference
    if (-not $?) { throw 'Afyx Forge removal failed.' }
} elseif (Test-Path -LiteralPath $ForgeRuntimeRoot) { Write-Host 'Afyx Forge Core: kept' }

if ($RemoveHostBridge) {
    $nodeCommand = Get-Command node -ErrorAction SilentlyContinue
    if (-not $nodeCommand) { throw 'Node.js is required to remove the owned host bridge runtime.' }
    if (-not (Test-Path -LiteralPath $HostBridgeRuntimeRoot)) { Write-Host 'Afyx Host Bridge: not installed' }
    elseif ($WhatIfPreference) { Write-Host "WhatIf: would remove owned host bridge runtime at $HostBridgeRuntimeRoot" }
    else {
        & $nodeCommand.Source (Join-Path $PSScriptRoot 'scripts\afyx-host-bridge-lifecycle.mjs') `
            '--uninstall' '--runtime-root' $HostBridgeRuntimeRoot
        if ($LASTEXITCODE -ne 0) { throw 'Afyx Universal Host Bridge removal failed.' }
    }
}

if ('claude-desktop' -in $Provider -and ($SelectedComponent.Count -or $RemoveProviderConfiguration) -and -not $WhatIfPreference) {
    & node (Join-Path $PSScriptRoot 'scripts\afyx-desktop-skills.mjs') uninstall $AfyxInstallRoot @SelectedComponent
    if ($LASTEXITCODE -ne 0) { throw 'Claude Desktop owned archive removal failed.' }
}
if ('claude' -in $Provider -and $ProviderScope -eq 'global' -and $RemoveProviderConfiguration -and -not $WhatIfPreference) {
    & node (Join-Path $PSScriptRoot 'scripts\afyx-global-routing.mjs') --providers claude --claude-home $ClaudeHome --apply --uninstall
    if ($LASTEXITCODE -ne 0) { throw 'Claude Code managed instructions could not be removed safely.' }
}
if ($PurgeBackups -or $PruneBackups) {
    $backupKeep = if ($PruneBackups) { 5 } else { 0 }
    # Context and Forge companions are runtime components, so they are not in $targets.
    $backupComponents = @($targets | ForEach-Object { $_.Component }) + @(if ($RemoveAfyxContext -or $removeCompanions) { 'afyx-context' }) + @(if ($RemoveAfyxForge -or $removeCompanions) { 'afyx-forge' })
    foreach ($backupComponent in $backupComponents) {
        Remove-AfyxRetainedBackups -Component $backupComponent -Keep $backupKeep -Confirm:$false -WhatIf:$WhatIfPreference
    }
    $backupNode = Get-Command node -ErrorAction SilentlyContinue
    if (-not $backupNode) { throw 'Node.js is required to verify provider backup ownership.' }
    $providerKeep = if ($PruneBackups) { 5 } else { 0 }
    $backupArguments = @((Join-Path $PSScriptRoot 'scripts\afyx-provider-backup.mjs'), 'prune-owned', ($Provider -join ','), $providerKeep)
    if ($WhatIfPreference) { $backupArguments += '--dry-run' }
    & $backupNode.Source @backupArguments
    if ($LASTEXITCODE -ne 0) { throw 'Some provider backups could not be verified and were preserved.' }
}
if ($skillRoots.Record -and -not $SelectedComponent.Count -and -not $WhatIfPreference) { Set-AfyxSharedSkillHosts -Path $skillRoots.HostsPath -Hosts $skillRoots.Hosts }
$backupRootDir = if ($env:AFYX_BACKUP_ROOT) { [IO.Path]::GetFullPath($env:AFYX_BACKUP_ROOT) } else { Join-Path $HOME '.afyx\backups' }
$preservedDirs = @(@($graphRoot, $ContextRuntimeRoot, $ForgeRuntimeRoot, $backupRootDir) | Where-Object { (Test-Path -LiteralPath $_) -and ($_ -ne $backupRootDir -or (Get-ChildItem -LiteralPath $_ -Recurse -File -Force | Select-Object -First 1)) })
if ($preservedDirs.Count -gt 0) {
    Write-Host "Preserved directories: $($preservedDirs -join ', ')"
    if ($All -and $PurgeBackups) { Write-Host 'AFYX could not verify what is left there as its own. Review it before removing it yourself.' }
    else { Write-Host 'For a complete wipe, run: npx afyx-engineering-kit uninstall --all --purge-backups' }
}
if ($WhatIfPreference) {
    Write-Host "WhatIf complete: $plannedSkills installed skill(s) would be backed up and removed. Runtimes and provider entries are kept unless selected with --all or a --remove option. Nothing was changed."
}
Write-Host 'ACE user state, project indexes, external software, and unrelated Codex configuration were not changed.'
if ($codexRemovalBlocked -or $providerRemovalBlocked) {
    $reasons = @()
    if ($codexRemovalBlocked) { $reasons += "Codex MCP removal requires a native Codex CLI because AFYX entries remain in $codexConfigFile" }
    if ($providerRemovalBlocked) { $reasons += "Some provider entries were blocked ($($providerBlockedDetail -join ', '))" }
    throw "PARTIAL: $($reasons -join '; '); independent cleanup completed."
}
if ($All -and -not $WhatIfPreference -and (Get-Command node -ErrorAction SilentlyContinue)) {
    & node (Join-Path $PSScriptRoot 'scripts\afyx-update-preferences.mjs') forget $AfyxInstallRoot
}
