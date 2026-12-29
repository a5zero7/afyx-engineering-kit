[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$SkillsRoot = (Join-Path $env:USERPROFILE '.agents\skills'),
    [switch]$Force,
    [switch]$ValidateOnly,
    [string[]]$ComponentAction = @(),
    [string]$Preset = '',
    [string[]]$CustomComponent = @(),
    [switch]$UpdateInstalled,
    [switch]$Offline,
    [switch]$NoBuildFallback,
    [switch]$AllowDirtySource,
    [switch]$AllowDowngrade,
    [switch]$InstallUsageTracker,
    [switch]$SkipUsageTracker,
    [switch]$SkipGraphMcp,
    [switch]$SkipGraphPathUpdate,
    [switch]$PortableWorkspace,
    [string[]]$Provider = @(),
    [ValidateSet('global', 'workspace')][string]$ProviderScope = 'global',
    [string]$WorkspaceRoot = (Get-Location).Path,
    [string]$GeminiHome = $(if ($env:AFYX_GEMINI_HOME) { $env:AFYX_GEMINI_HOME } else { Join-Path $env:USERPROFILE '.gemini' }),
    [string]$ClaudeHome = $(if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $env:USERPROFILE '.claude' }),
    [string]$ClaudeConfigDir = $(if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { '' }),
    [switch]$SkipProviderConfiguration,
    [switch]$PlanJson,
    [string]$ExpectedPlan = '',
    [string]$ContextRuntimeRoot = $(if ($env:AFYX_CONTEXT_RUNTIME_ROOT) { $env:AFYX_CONTEXT_RUNTIME_ROOT } else { Join-Path $env:USERPROFILE '.afyx\context' }),
    [string]$ForgeRuntimeRoot = $(if ($env:AFYX_FORGE_RUNTIME_ROOT) { $env:AFYX_FORGE_RUNTIME_ROOT } else { Join-Path $env:USERPROFILE '.afyx\forge' }),
    [string]$GraphRuntimeRoot = $(if ($env:AFYX_GRAPH_RUNTIME_ROOT) { $env:AFYX_GRAPH_RUNTIME_ROOT } else { Join-Path $env:USERPROFILE '.afyx\graph' }),
    [string]$AfyxInstallRoot = $(if ($env:AFYX_INSTALL_ROOT) { $env:AFYX_INSTALL_ROOT } else { Join-Path $env:USERPROFILE '.afyx' }),
    [string]$HostBridgeRuntimeRoot = $(if ($env:AFYX_HOST_BRIDGE_RUNTIME_ROOT) { $env:AFYX_HOST_BRIDGE_RUNTIME_ROOT } else { Join-Path $env:USERPROFILE '.afyx\host-bridge' })
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Import-Module (Join-Path $PSScriptRoot 'scripts\lib\AfyxTerminal.psm1') -Force

# Bare interactive entrypoints share the Node UX. Explicit native script options
# and noninteractive automation retain their existing backend contract.
if ($PSBoundParameters.Count -eq 0 -and -not $env:CI -and $env:AFYX_INSTALL_UI_OWNER -ne 'node' -and
    (Test-AfyxInteractiveTerminal)) {
    $interactiveNode = Get-Command node -ErrorAction SilentlyContinue
    if ($interactiveNode) {
        & $interactiveNode.Source (Join-Path $PSScriptRoot 'bin\afyx-engineering-kit.mjs') install
        exit $LASTEXITCODE
    }
}

$packageRoot = $PSScriptRoot
$kitPkgVersion = (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'package.json') -Encoding utf8 | ConvertFrom-Json).version
if ($UpdateInstalled) {
    $saved = & node (Join-Path $packageRoot 'scripts/afyx-update-preferences.mjs') read $AfyxInstallRoot $WorkspaceRoot
    # The reader has already explained the refusal; a PowerShell stack would only hide it.
    if ($LASTEXITCODE -ne 0 -or !$saved) { exit 2 }
    $preferences = $saved -split '\|'
    if (!$Provider.Count -and $preferences[0]) { $Provider = $preferences[0] -split ',' }
    if (!$PSBoundParameters.ContainsKey('ProviderScope')) { $ProviderScope = $preferences[2] }
    if (!$Preset -and !$ComponentAction.Count -and !$Force -and !$InstallUsageTracker -and !$SkipUsageTracker) {
        $Preset = $preferences[1]
        if (!$CustomComponent.Count -and $preferences[3]) { $CustomComponent = $preferences[3] -split ';' }
    }
    if ($preferences[4] -eq 'true') { $SkipProviderConfiguration = $true }
    if ($preferences[5] -eq 'true') { $SkipGraphMcp = $true }
    if ($preferences[6] -eq 'true') { $PortableWorkspace = $true }
    if ($preferences[7] -eq 'true') { $SkipGraphPathUpdate = $true }
}
Import-Module (Join-Path $packageRoot 'scripts\lib\AfyxInstallerProgress.psm1') -Force
if ($env:AFYX_INSTALL_UI_OWNER -eq 'node') { [Console]::OutputEncoding = [Text.UTF8Encoding]::new($false) }
if ($ComponentAction.Count) {
    $ComponentAction = @($ComponentAction | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
}
if (($PlanJson -or $ExpectedPlan) -and -not $Preset) { throw 'Structured planning requires an explicit preset.' }
if ($CustomComponent.Count) {
    $CustomComponent = @($CustomComponent | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
}
if ($Provider.Count) {
    $Provider = @($Provider | ForEach-Object { $_ -split ',' } | ForEach-Object { $_.Trim() } | Where-Object { $_ })
}
$bundledEfficientCoding = if (Test-Path (Join-Path $packageRoot 'skills\afyx-efficient-coding')) { Join-Path $packageRoot 'skills\afyx-efficient-coding' } else { Join-Path $packageRoot 'skills\efficient-coding' }
$bundledOdooEngineering = if (Test-Path (Join-Path $packageRoot 'skills\afyx-odoo-engineering')) { Join-Path $packageRoot 'skills\afyx-odoo-engineering' } else { Join-Path $packageRoot 'skills\odoo-engineering' }
$bundledEngineeringExpert = Join-Path $packageRoot 'skills\afyx-engineering-expert'
$bundledUiArchitect = Join-Path $packageRoot 'skills\afyx-ui-architect'
$efficientTarget = Join-Path $SkillsRoot 'afyx-efficient-coding'
$odooTarget = Join-Path $SkillsRoot 'afyx-odoo-engineering'
$expertTarget = Join-Path $SkillsRoot 'afyx-engineering-expert'
$uiArchitectTarget = Join-Path $SkillsRoot 'afyx-ui-architect'
$usageTrackerInstaller = Join-Path $packageRoot 'scripts\install-codex-usage-tracker.ps1'
$graphInstaller = Join-Path $packageRoot 'scripts\install-afyx-graph.ps1'
$graphMetadataPath = Join-Path $packageRoot 'afyx-graph\afyx-graph.json'
$contextInstaller = Join-Path $packageRoot 'scripts\install-afyx-context.ps1'
$contextMetadataPath = Join-Path $packageRoot 'afyx-context\afyx-context.json'
$contextCompanionSource = Join-Path $packageRoot 'skills\afyx-context'
$forgeInstaller = Join-Path $packageRoot 'scripts\install-afyx-forge.ps1'
$forgeMetadataPath = Join-Path $packageRoot 'afyx-forge\afyx-forge.json'
$forgeCompanionSource = Join-Path $packageRoot 'skills\afyx-forge'
$graphRuntimeRoot = if ($GraphRuntimeRoot) { $GraphRuntimeRoot } elseif ($env:AFYX_GRAPH_RUNTIME_ROOT) { $env:AFYX_GRAPH_RUNTIME_ROOT } else { Join-Path $env:USERPROFILE '.afyx\graph' }
$codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }

if ($InstallUsageTracker -and $SkipUsageTracker) { throw '-InstallUsageTracker and -SkipUsageTracker cannot be used together.' }

# One component truth: scripts/components.json, read through the shared module.
Import-Module (Join-Path $packageRoot 'scripts\lib\AfyxComponents.psm1') -Force
Import-Module (Join-Path $packageRoot 'scripts\lib\AfyxPlatform.psm1') -Force
Import-Module (Join-Path $packageRoot 'scripts\lib\AfyxSkillLifecycle.psm1') -Force -DisableNameChecking
$terminal = New-AfyxTerminalContext
$providerRegistry = @(Get-AfyxProviderRegistry)
$providerIds = @($providerRegistry | ForEach-Object { [string]$_.provider })
$codexHost = Get-AfyxCodexHost
$codexCommandDetected = if ($codexHost.State -eq 'CLI_READY') { [pscustomobject]@{ Source = $codexHost.Path } } else { $null }
$agyCommandDetected = Get-Command agy -ErrorAction SilentlyContinue
$antigravityCommandDetected = if ($agyCommandDetected) { $agyCommandDetected } else { Get-Command antigravity -ErrorAction SilentlyContinue }
$claudeCommandDetected = (Get-Command claude -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1)
$vscodeExtensionDetected = [bool](Get-ChildItem -Path (Join-Path $env:USERPROFILE '.vscode\extensions\openai.chatgpt-*') -Directory -ErrorAction SilentlyContinue | Select-Object -First 1)
# Read-only IDE discovery: use canonical detectClaudeHost (--claude-host) when node is available.
$claudeVsCodeDetected = $false
$claudeAvailabilityState = 'UNAVAILABLE'
$claudeProbeNode = Get-Command node -ErrorAction SilentlyContinue
if ($claudeProbeNode) {
    try {
        $claudeHostJson = (& $claudeProbeNode.Source (Join-Path $packageRoot 'scripts\afyx-provider-inventory.mjs') '--claude-host' 2>$null) -join ''
        if ($LASTEXITCODE -eq 0 -and $claudeHostJson) {
            $claudeHostObj = $claudeHostJson | ConvertFrom-Json -ErrorAction Stop
            if ($claudeHostObj.cliPath) { $claudeCommandDetected = [pscustomobject]@{ Source = [string]$claudeHostObj.cliPath } }
            $claudeVsCodeDetected = [bool]($claudeHostObj.extensionPresent -or $claudeHostObj.desktopCodeConfigured)
            $claudeAvailabilityState = switch ([string]$claudeHostObj.state) {
                'CLAUDE_CLI_AND_EXTENSION_PRESENT' { 'CLI_AND_EXTENSION' }
                'CLAUDE_CLI_PRESENT' { 'CLI_AVAILABLE' }
                'CLAUDE_VSCODE_EXTENSION_PRESENT' { 'EXTENSION_ONLY' }
                'CLAUDE_DESKTOP_CODE_CONFIG_PRESENT' { 'EXTENSION_ONLY' }
                default { 'UNAVAILABLE' }
            }
        }
    } catch { }
}
if ($claudeAvailabilityState -eq 'UNAVAILABLE') {
    $claudeCommandDetected = (Get-Command claude -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1)
    if (-not $claudeProbeNode) {
    $claudeVsCodeDetected = [bool](Get-ChildItem -Path (Join-Path $env:USERPROFILE '.vscode\extensions\anthropic.claude-code-*') -Directory -ErrorAction SilentlyContinue | Select-Object -First 1)
    }
    $claudeAvailabilityState = if ($claudeCommandDetected -and $claudeVsCodeDetected) {
        'CLI_AND_EXTENSION'
    } elseif ($claudeCommandDetected) {
        'CLI_AVAILABLE'
    } elseif ($claudeVsCodeDetected) {
        'EXTENSION_ONLY'
    } else {
        'UNAVAILABLE'
    }
}
$antigravityIdeCandidates = @(
    $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Programs\Antigravity\Antigravity.exe' }),
    $(if ($env:LOCALAPPDATA) { Join-Path $env:LOCALAPPDATA 'Programs\Google Antigravity\Antigravity.exe' }),
    $(if ($env:ProgramFiles) { Join-Path $env:ProgramFiles 'Google\Antigravity\Antigravity.exe' })
) | Where-Object { $_ }
$antigravityIdePath = @($antigravityIdeCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf } | Select-Object -First 1)
$antigravityIdeDetected = $antigravityIdePath.Count -gt 0
$explicitSelection = @(
    @('Preset', 'CustomComponent', 'ComponentAction', 'Provider', 'Force', 'UpdateInstalled', 'InstallUsageTracker', 'SkipUsageTracker', 'SkipProviderConfiguration', 'Confirm') |
        Where-Object { $PSBoundParameters.ContainsKey($_) }
)
$wizardMode = $terminal.Interactive -and -not $ValidateOnly -and -not $WhatIfPreference -and -not $env:CI -and $explicitSelection.Count -eq 0
if ($wizardMode) {
    $inventoryNode = Get-Command node -ErrorAction SilentlyContinue
    $providerInventory = @()
    if ($inventoryNode) {
        $inventoryJson = & $inventoryNode.Source (Join-Path $packageRoot 'scripts\afyx-provider-inventory.mjs')
        if ($LASTEXITCODE -eq 0 -and $inventoryJson) {
            $providerInventory = @($inventoryJson | ConvertFrom-Json)
        }
    }
    if ($providerInventory.Count) {
        $codexProduct = $providerInventory | Where-Object { $_.id -eq 'codex' } | Select-Object -First 1
        $claudeProduct = $providerInventory | Where-Object { $_.id -eq 'claude' } | Select-Object -First 1
        $antigravityProduct = $providerInventory | Where-Object { $_.id -eq 'antigravity' } | Select-Object -First 1
        $vscodeExtensionDetected = @($codexProduct.products | Where-Object { $_.type -eq 'VS Code Extension' }).Count -gt 0
        $claudeVsCodeDetected = @($claudeProduct.products | Where-Object { $_.type -eq 'VS Code Extension' }).Count -gt 0
        $antigravityIdeDetected = @($antigravityProduct.products | Where-Object { $_.type -eq 'IDE/Desktop' }).Count -gt 0
        $claudeAvailabilityState = if ($claudeCommandDetected -and $claudeVsCodeDetected) { 'CLI_AND_EXTENSION' }
            elseif ($claudeCommandDetected) { 'CLI_AVAILABLE' }
            elseif ($claudeVsCodeDetected) { 'EXTENSION_ONLY' }
            else { 'UNAVAILABLE' }
    }
    $providerSnapshot = @()
    foreach ($entry in @($providerInventory | Where-Object { $_.supported })) {
        $providerSnapshot += [string]$entry.name
        if (-not @($entry.products).Count) { $providerSnapshot += '  - Unavailable' }
        foreach ($product in @($entry.products)) {
            $versionLabel = if ($product.version) { " · $($product.version)" } else { '' }
            $providerSnapshot += "  + $($product.type) · Installed$versionLabel"
        }
    }
    $otherDetected = @($providerInventory | Where-Object { -not $_.supported -and $_.installed })
    if ($otherDetected.Count) {
        $providerSnapshot += 'OTHER DETECTED'
        foreach ($entry in $otherDetected) { $providerSnapshot += "  - $($entry.name) · $($entry.status)" }
    }
    if (-not $providerSnapshot.Count) { $providerSnapshot = @('Provider inventory unavailable') }
    Enable-AfyxDashboard -Terminal $terminal -Providers $providerSnapshot
}
if (-not (Test-AfyxDashboard -Terminal $terminal)) {
    Show-AfyxBanner -Terminal $terminal -Subtitle "v$kitPkgVersion — Installer"
}

$summary = $null
try {
if ($wizardMode) {
    try {
        Show-AfyxStep -Current 1 -Terminal $terminal
        Write-AfyxSection -Title 'Welcome & Environment' -Terminal $terminal
        Write-AfyxStatus -Status INFO -Name 'Afyx Forge Core' -Detail 'optional Alpha assistive planner; formal 36-cell eval waived/not run; autonomous execution not authorized' -Terminal $terminal
        Write-AfyxStatus -Status INFO -Name 'Afyx Context' -Detail 'optional to install; enabled by default when healthy; used only when needed' -Terminal $terminal
        $presetOptions = @(
            [pscustomobject]@{ Id = 'recommended'; Label = 'Recommended'; Detail = 'everyday engineering: Efficient Coding, Graph, Context, Forge, Usage'; Enabled = $true },
            [pscustomobject]@{ Id = 'minimal'; Label = 'Minimal'; Detail = 'coding guidance skill only, used when you ask for it'; Enabled = $true },
            [pscustomobject]@{ Id = 'full'; Label = 'Full'; Detail = 'all 8 components; adds Expert, UI Architect, Odoo'; Enabled = $true },
            [pscustomobject]@{ Id = 'custom'; Label = 'Custom'; Detail = 'choose the components yourself'; Enabled = $true }
        )
        Show-AfyxStep -Current 2 -Terminal $terminal
        $Preset = Read-AfyxSingleChoice -Prompt 'Which kit should be installed?' -Options $presetOptions -DefaultId 'recommended' -Terminal $terminal
        Write-AfyxStatus -Status INFO -Name 'Preset selected' -Detail $Preset -Terminal $terminal
        if ($Preset -eq 'custom') {
            $componentOptions = @()
            foreach ($component in @(Get-AfyxComponentContract)) {
                $detail = "$($component.type); $($component.tier)"
                if ([string]$component.id -eq 'afyx-context') { $detail += '; optional to install, enabled unless explicitly OFF, used on demand' }
                elseif ([string]$component.id -eq 'afyx-forge') { $detail += '; alpha; bounded engineering guidance' }
                elseif ([string]$component.id -eq 'codex-usage-tracking') { $detail += '; Codex/Windows only' }
                $componentOptions += [pscustomobject]@{ Id = [string]$component.id; Label = [string]$component.name; Detail = $detail; Enabled = $true }
            }
            $CustomComponent = @(Read-AfyxMultiChoice -Prompt 'Which components should be installed?' -Options $componentOptions -DefaultId @('efficient-coding', 'odoo-engineering') -Terminal $terminal)
            Write-AfyxStatus -Status INFO -Name 'Components selected' -Detail ($CustomComponent -join ', ') -Terminal $terminal
        }

        Show-AfyxStep -Current 3 -Terminal $terminal
        $codexDetected = [bool]$codexCommandDetected
        $antigravityDetected = [bool]$antigravityCommandDetected
        $claudeDetail = switch ($claudeAvailabilityState) {
            'CLI_AND_EXTENSION' { 'CLI and VS Code extension detected; MCP supported' }
            'CLI_AVAILABLE' { 'native CLI detected; MCP adapter supported' }
            'EXTENSION_ONLY' { 'VS Code extension detected — standalone CLI unavailable' }
            default { 'not detected: claude CLI or VS Code extension' }
        }
        $claudeEnabled = $claudeAvailabilityState -ne 'UNAVAILABLE'
        $providerOptions = @(
            [pscustomobject]@{ Id = 'codex'; Label = 'Codex'; Detail = $(if ($codexDetected) { 'native CLI detected' } elseif ($vscodeExtensionDetected) { 'extension detected; native Codex CLI is still required for MCP configuration' } else { $codexHost.Detail }); Enabled = $codexDetected },
            [pscustomobject]@{ Id = 'antigravity'; Label = 'Antigravity'; Detail = $(if ($antigravityDetected) { 'CLI detected; MCP adapter supported' } elseif ($antigravityIdeDetected) { 'IDE detected; compatible CLI not found, MCP integration unavailable' } else { 'not detected: agy/antigravity CLI or recognized IDE path' }); Enabled = $antigravityDetected },
            [pscustomobject]@{ Id = 'claude'; Label = 'Claude Code'; Detail = $claudeDetail; Enabled = $claudeEnabled },
            [pscustomobject]@{ Id = 'skip'; Label = 'No host'; Detail = 'skills/runtimes only; no MCP registration'; Enabled = $true }
        )
        $supportedOptions = @($providerOptions | Where-Object { $_.Id -ne 'skip' })
        $unsupportedOptions = @($providerInventory | Where-Object { -not $_.supported -and $_.installed } | ForEach-Object {
            [pscustomobject]@{ Id = [string]$_.id; Label = [string]$_.name; Detail = "$($_.status) · no AFYX provider configuration"; Enabled = $false }
        })
        $providerOptions = @($supportedOptions + $unsupportedOptions | Sort-Object -Property Label) + @($providerOptions | Where-Object { $_.Id -eq 'skip' })
        $detectedProviderDefaults = @($providerOptions | Where-Object { $_.Enabled -and $_.Id -ne 'skip' } | ForEach-Object { $_.Id })
        if (-not $detectedProviderDefaults.Count) { $detectedProviderDefaults = @('skip') }
        $providerChoice = @(Read-AfyxMultiChoice -Prompt 'Which hosts should use AFYX?' -Options $providerOptions -DefaultId $detectedProviderDefaults -Terminal $terminal)
        Write-AfyxStatus -Status INFO -Name 'Provider selection' -Detail ($providerChoice -join ', ') -Terminal $terminal
        if ('skip' -in $providerChoice) {
            if ($providerChoice.Count -ne 1) { throw '"No host" cannot be combined with a host.' }
            $Provider = @()
            $SkipProviderConfiguration = $true
        } else {
            $Provider = @($providerChoice)
            if (-not $Provider.Count) { $SkipProviderConfiguration = $true }
        }
        if (@($Provider | Where-Object { $_ -in @('antigravity', 'claude') }).Count) {
            $workspaceCompatible = ('codex' -notin $Provider) -and ('antigravity' -notin $Provider)
            $scopeOptions = @(
                [pscustomobject]@{ Id = 'workspace'; Label = 'Workspace'; Detail = $(if ($workspaceCompatible) { 'project-local provider skills and MCP configuration' } else { 'unavailable when Codex or Antigravity is selected; their MCP registration is global-scoped' }); Enabled = $workspaceCompatible },
                [pscustomobject]@{ Id = 'global'; Label = 'Global'; Detail = 'user-level configuration for every selected provider'; Enabled = $true }
            )
            $ProviderScope = Read-AfyxSingleChoice -Prompt 'Choose compatible provider scope' -Options $scopeOptions -DefaultId $(if ($workspaceCompatible) { 'workspace' } else { 'global' }) -Terminal $terminal
            Write-AfyxStatus -Status INFO -Name 'Provider scope' -Detail $ProviderScope -Terminal $terminal
        }
    } catch [System.OperationCanceledException] {
        Write-AfyxStatus -Status SKIPPED -Name 'Installation cancelled' -Detail 'no configuration changes were made' -Terminal $terminal
        exit 130
    }
}

if (-not $Provider.Count) {
    if (-not $wizardMode -and -not $SkipProviderConfiguration -and -not $ValidateOnly -and -not $WhatIfPreference -and -not $env:CI -and $terminal.Interactive) {
        $detected = @()
        if ($codexCommandDetected) { $detected += 'codex' }
        if ($antigravityCommandDetected) { $detected += 'antigravity' }
        if ($claudeCommandDetected) { $detected += 'claude' }
        Write-Host "Provider hosts detected: $(if ($detected.Count) { $detected -join ', ' } else { 'none' })"
        do { $choice = (Read-Host 'Provider selection: [A] All detected / [R] Recommended Codex / [C] Custom / [S] Skip [A]').Trim() } until ($choice -match '(?i)^(|a|all|r|recommended|c|custom|s|skip)$')
        if ($choice -match '(?i)^(|a|all)$') { if ($detected.Count) { $Provider = $detected } else { $SkipProviderConfiguration = $true } }
        elseif ($choice -match '(?i)^(c|custom)$') { $Provider = @((Read-Host 'Provider ids (comma-separated)').Split(',') | ForEach-Object { $_.Trim() } | Where-Object { $_ }) }
        elseif ($choice -match '(?i)^(s|skip)$') { $SkipProviderConfiguration = $true }
        else { $Provider = @('codex') }
    } elseif (-not $SkipProviderConfiguration) { $Provider = @('codex') }
}
$unknownProviders = @($Provider | Where-Object { $_ -notin $providerIds })
if ($unknownProviders.Count) { throw "Unknown provider(s): $($unknownProviders -join ', ')" }
if ('claude-desktop' -in $Provider -and $ProviderScope -ne 'global') { throw 'Claude Desktop requires global scope.' }
$Provider = @($providerIds | Where-Object { $_ -in $Provider })
$providerSkillRoots = @()
$codexDuplicateRoot = $null
if ('codex' -in $Provider) {
    $providerSkillRoots += $(if ($PSBoundParameters.ContainsKey('SkillsRoot')) { $SkillsRoot } else { Join-Path $env:USERPROFILE '.agents\skills' })
    $codexHomeSkills = Join-Path $codexHome 'skills'
    # Codex reads ~/.agents/skills itself, and $name loads nothing when two skills share that name. Its own folder is only for another skills root.
    if ([IO.Path]::GetFullPath($providerSkillRoots[0]) -ne [IO.Path]::GetFullPath((Join-Path $env:USERPROFILE '.agents\skills'))) { $providerSkillRoots += $codexHomeSkills }
    else { $codexDuplicateRoot = $codexHomeSkills }
}
if ('antigravity' -in $Provider) {
    if ($ProviderScope -eq 'workspace') { $providerSkillRoots += (Join-Path $WorkspaceRoot '.agents\skills') }
    else {
        $providerSkillRoots += @((Join-Path $GeminiHome 'config\skills'), (Join-Path $GeminiHome 'antigravity-cli\skills'))
        $antigravityIdeSkills = Join-Path $GeminiHome 'antigravity\skills'
        $providerSkillRoots += $antigravityIdeSkills
    }
}
if ('claude' -in $Provider) {
    $providerSkillRoots += $(if ($ProviderScope -eq 'workspace') { Join-Path $WorkspaceRoot '.claude\skills' } else { Join-Path $ClaudeHome 'skills' })
}
if (-not $PSBoundParameters.ContainsKey('SkillsRoot') -and $providerSkillRoots.Count) { $SkillsRoot = $providerSkillRoots[0] }
$primarySkillsPath = [System.IO.Path]::GetFullPath($SkillsRoot)
$additionalSkillRoots = @($providerSkillRoots |
    Where-Object { [System.IO.Path]::GetFullPath($_) -ne $primarySkillsPath } |
    Select-Object -Unique)
$efficientTarget = Join-Path $SkillsRoot 'afyx-efficient-coding'
$odooTarget = Join-Path $SkillsRoot 'afyx-odoo-engineering'
$expertTarget = Join-Path $SkillsRoot 'afyx-engineering-expert'
$uiArchitectTarget = Join-Path $SkillsRoot 'afyx-ui-architect'
$componentContext = New-AfyxComponentContext -SkillsRoot $SkillsRoot -GraphRoot $graphRuntimeRoot -ContextRoot $ContextRuntimeRoot -ForgeRoot $ForgeRuntimeRoot -CodexHome $codexHome
$componentStates = @{}
foreach ($componentState in (Get-AfyxComponentStates -Context $componentContext)) { $componentStates[$componentState.Id] = $componentState }
foreach ($component in (Get-AfyxComponentContract | Where-Object { $_.type -eq 'skill' })) {
    $state = $componentStates[[string]$component.id]
    if ($state.State -eq 'NOT INSTALLED') { continue }
    $installedOwnership = Get-AfyxSkillOwnership -Target $state.Path -Component ([string]$component.id) -ExpectedOwner ([string]$component.ownership)
    if ($installedOwnership -eq 'AFYX_OWNED_MODIFIED') {
        $state.State = 'DRIFTED'
        $state.Detail = 'Afyx ownership verified but installed content was modified'
    } elseif ($installedOwnership -notin @('AFYX_OWNED_UNMODIFIED', 'EXTERNAL_UPSTREAM')) {
        $state.State = 'UNKNOWN'
        $state.Detail = "installed ownership is $installedOwnership"
    }
}
function Invoke-AfyxGitProbe([string[]]$GitArguments) {
    $git = Get-Command git -ErrorAction SilentlyContinue
    if (-not $git) { return '' }
    try {
        $ErrorActionPreference = 'Continue'
        $result = (& $git.Source -C $packageRoot @GitArguments 2>$null) -join ''
        if ($LASTEXITCODE -eq 0) { return $result.Trim() }
    } catch { Write-Verbose 'Git source identity probe failed' }
    return ''
}
$expectedKitRevision = if ((Get-Command git -ErrorAction SilentlyContinue) -and (Test-Path -LiteralPath (Join-Path $packageRoot '.git'))) {
    Invoke-AfyxGitProbe @('rev-parse', 'HEAD')
} elseif (Test-Path -LiteralPath (Join-Path $packageRoot '.afyx-source-revision') -PathType Leaf) {
    (Get-Content -Raw -LiteralPath (Join-Path $packageRoot '.afyx-source-revision')).Trim()
} else { '' }
function Get-ExpectedRuntimeRevision([string]$ComponentId) {
    if ($ComponentId -eq 'afyx-graph') {
        $manifestPath = Join-Path $packageRoot 'afyx-graph\engine\release\RELEASE-MANIFEST.json'
        $sumsPath = Join-Path $packageRoot 'afyx-graph\engine\release\SHA256SUMS'
        if ((Test-Path -LiteralPath $manifestPath -PathType Leaf) -and (Test-Path -LiteralPath $sumsPath -PathType Leaf)) {
            try {
                $manifest = Get-Content -Raw -LiteralPath $manifestPath -Encoding utf8 | ConvertFrom-Json -ErrorAction Stop
                $rev = [string]$manifest.source_revision
                if ($rev -match '^[0-9a-f]{40}$' -and (-not (Test-Path -LiteralPath (Join-Path $packageRoot '.git')) -or $env:AFYX_GRAPH_ACCEPT_LOCAL_CACHE -eq '1' -or $rev -eq $expectedKitRevision)) {
                    return $rev
                }
            } catch { }
        }
    }
    return $expectedKitRevision
}
foreach ($component in (Get-AfyxComponentContract | Where-Object { $_.type -eq 'runtime' })) {
    $cid = [string]$component.id
    $state = $componentStates[$cid]
    if (-not $state -or $state.State -ne 'HEALTHY') { continue }
    $expectedRev = Get-ExpectedRuntimeRevision $cid
    Update-AfyxRuntimeDrift -State $state -ExpectedRelease $expectedRev
}
$componentActions = @{}
$retiredComponentIds = @('prompt-master', 'headroom')
function Assert-ActiveComponentId([string]$Id) {
    if ($Id -in $retiredComponentIds) {
        throw "Component '$Id' is retired from Afyx Kit and remains externally/user managed; no changes were made."
    }
}
foreach ($specification in $ComponentAction) {
    if ($specification -notmatch '^([a-z0-9-]+)=(skip|install|update|repair|adopt)$') {
        throw "Invalid -ComponentAction '$specification'. Use component-id=skip|install|update|repair|adopt."
    }
    Assert-ActiveComponentId $Matches[1]
    $id = switch ($Matches[1]) {
        'efficient-coding' { 'afyx-efficient-coding' }
        'odoo-engineering' { 'afyx-odoo-engineering' }
        'codex-usage-tracking' { 'afyx-usage-intelligence' }
        default { $Matches[1] }
    }
    $componentActions[$id] = $Matches[2]
}
$knownSelectable = @('afyx-efficient-coding', 'afyx-odoo-engineering', 'efficient-coding', 'odoo-engineering', 'afyx-engineering-expert', 'afyx-ui-architect', 'afyx-graph', 'afyx-context', 'afyx-forge', 'afyx-usage-intelligence', 'codex-usage-tracking')
foreach ($id in $componentActions.Keys) { if ($id -notin $knownSelectable) { throw "Unknown selectable component: $id" } }
if ($Preset -and $Preset -notin @('minimal', 'recommended', 'full', 'custom')) { throw "Unknown preset: $Preset" }
if (-not $Preset -and $CustomComponent.Count) { throw '-CustomComponent requires -Preset custom.' }
foreach ($id in $CustomComponent) { Assert-ActiveComponentId $id }
if ($Preset -and ($ComponentAction.Count -or $Force -or $InstallUsageTracker -or $SkipUsageTracker)) {
    throw 'A preset is immutable for one operation; do not combine it with ComponentAction, Force, InstallUsageTracker, or SkipUsageTracker.'
}
$controlPlan = if ($Preset) { Get-AfyxControlPlan -Preset $Preset -CustomComponent $CustomComponent -Provider $Provider -Context $componentContext -StateById $componentStates } else { $null }

function Get-AvailableVersion([string]$Id) {
    switch ($Id) {
        { $_ -in @('afyx-efficient-coding', 'efficient-coding') } { return Get-AfyxSkillVersion -Directory $bundledEfficientCoding }
        { $_ -in @('afyx-odoo-engineering', 'odoo-engineering') } { return Get-AfyxSkillVersion -Directory $bundledOdooEngineering }
        'afyx-engineering-expert' { return Get-AfyxSkillVersion -Directory $bundledEngineeringExpert }
        'afyx-ui-architect' { return Get-AfyxSkillVersion -Directory $bundledUiArchitect }
        'afyx-graph' { return (Get-Content -Raw -LiteralPath $graphMetadataPath | ConvertFrom-Json).product_version }
        'afyx-context' { return (Get-Content -Raw -LiteralPath $contextMetadataPath | ConvertFrom-Json).product_version }
        'afyx-forge' { return (Get-Content -Raw -LiteralPath $forgeMetadataPath | ConvertFrom-Json).product_version }
        { $_ -in @('afyx-usage-intelligence', 'codex-usage-tracking') } {
            $usageMetaPath = Join-Path $packageRoot 'tools\afyx-usage-intelligence\metadata.json'
            if (Test-Path -LiteralPath $usageMetaPath -PathType Leaf) {
                return (Get-Content -Raw -LiteralPath $usageMetaPath -Encoding utf8 | ConvertFrom-Json).product_version
            }
            return ''
        }
        default { return '' }
    }
}

function Compare-AfyxVersion([string]$Installed, [string]$Available) {
    if (-not $Installed -or -not $Available) { return 0 }
    try { return ([version]$Installed).CompareTo([version]$Available) }
    catch { return [string]::Compare($Installed, $Available, $true) }
}

function Test-AfyxKeepsNewer([string]$Installed, [string]$Available) {
    return -not ($AllowDowngrade -or $Force) -and (Compare-AfyxVersion $Installed $Available) -gt 0
}

function Get-AfyxKeepsNewerText([string]$Label, [string]$Installed, [string]$Available) {
    return "${Label}: kept $Installed, newer than $Available in this package. Use --allow-downgrade to replace it."
}

function Get-ComponentAction([string]$Id, [string]$Label) {
    $aliasId = switch ($Id) {
        'efficient-coding' { 'afyx-efficient-coding' }
        'odoo-engineering' { 'afyx-odoo-engineering' }
        'codex-usage-tracking' { 'afyx-usage-intelligence' }
        default { $Id }
    }
    $state = if ($componentStates.ContainsKey($Id)) { $componentStates[$Id] } elseif ($componentStates.ContainsKey($aliasId)) { $componentStates[$aliasId] } else { $null }
    if ($componentActions.ContainsKey($Id)) { $action = $componentActions[$Id] }
    elseif ($componentActions.ContainsKey($aliasId)) { $action = $componentActions[$aliasId] }
    elseif ($controlPlan) {
        $matching = @($controlPlan.Components | Where-Object { $_.Id -eq $Id -or $_.Id -eq $aliasId })
        if ($matching.Count -gt 0) {
            $planItem = $matching[0]
            if (-not $planItem.Desired -or $planItem.Drift -eq 'NOT_APPLICABLE') { $action = 'skip' }
            elseif ($planItem.Repair -eq 'BLOCKED') { $action = 'blocked' }
            elseif ($planItem.Repair -eq 'INSTALL') { $action = 'install' }
            elseif ($planItem.Repair -eq 'REPAIR') { $action = 'repair' }
            else {
                $available = Get-AvailableVersion $Id
                if (-not $available) { $available = Get-AvailableVersion $aliasId }
                if ($state -and $state.State -eq 'HEALTHY' -and $available) {
                    $comp = Compare-AfyxVersion $state.Version $available
                    if ($comp -lt 0) { $action = 'update' }
                    elseif ($comp -gt 0 -and ($AllowDowngrade -or $Force)) { $action = 'downgrade' }
                    elseif ($planItem.Drift -eq 'IN_SYNC' -or $comp -eq 0) {
                        $action = if ($Force) { 'update' } else { 'skip' }
                    }
                    else { $action = if ($Force) { 'update' } else { 'skip' } }
                } else { $action = 'skip' }
            }
        } else {
            $action = 'skip'
        }
    }
    elseif ($Force) {
        if ($state.State -eq 'UNKNOWN') { throw "$Label ownership is unknown; -Force cannot take ownership." }
        $available = Get-AvailableVersion $Id
        $action = if ($state.State -eq 'NOT INSTALLED') { 'install' }
            elseif ($state.State -in @('INCOMPLETE', 'INVALID', 'DRIFTED')) { 'repair' }
            elseif ($available -and (Compare-AfyxVersion $state.Version $available) -gt 0) { 'downgrade' }
            else { 'update' }
    } elseif ($UpdateInstalled) {
        $available = Get-AvailableVersion $Id
        if ($state.State -in @('INCOMPLETE', 'INVALID', 'DRIFTED')) { $action = 'repair' }
        elseif ($state.State -eq 'HEALTHY' -and $available) {
            $comp = Compare-AfyxVersion $state.Version $available
            if ($comp -lt 0) { $action = 'update' }
            elseif ($comp -gt 0 -and $AllowDowngrade) { $action = 'downgrade' }
            else { $action = 'skip' }
        } else { $action = 'skip' }
    } elseif ($WhatIfPreference -or $env:CI -or -not $terminal.Interactive) { $action = 'skip' }
    else {
        $available = Get-AvailableVersion $Id
        $versionDetail = if ($state.Version -or $available) { " installed=$($state.Version) available=$available" } else { '' }
        if ($state.State -eq 'NOT INSTALLED') {
            do { $answer = (Read-Host "$Label is not installed.$versionDetail [I] Install / [S] Skip [S]").Trim() } until ($answer -match '(?i)^(|i|install|s|skip)$')
            $action = if ($answer -match '(?i)^(i|install)$') { 'install' } else { 'skip' }
        } elseif ($state.State -eq 'HEALTHY') {
            $default = if ($available -and (Compare-AfyxVersion $state.Version $available) -lt 0) { 'U' } else { 'S' }
            do { $answer = (Read-Host "$Label is healthy.$versionDetail [U] Update / [S] Skip [$default]").Trim() } until ($answer -match '(?i)^(|u|update|s|skip)$')
            $action = if ($answer -match '(?i)^(u|update)$' -or (-not $answer -and $default -eq 'U')) { 'update' } else { 'skip' }
        } elseif ($state.State -in @('INCOMPLETE', 'INVALID', 'DRIFTED')) {
            do { $answer = (Read-Host "$Label is $($state.State): $($state.Detail) [R] Repair / [S] Skip [S]").Trim() } until ($answer -match '(?i)^(|r|repair|s|skip)$')
            $action = if ($answer -match '(?i)^(r|repair)$') { 'repair' } else { 'skip' }
        } else {
            do { $answer = (Read-Host "$Label ownership/health is unknown. [A] Adopt verified legacy install / [S] Skip [S]").Trim() } until ($answer -match '(?i)^(|a|adopt|s|skip)$')
            $action = if ($answer -match '(?i)^(a|adopt)$') { 'adopt' } else { 'skip' }
        }
    }
    if ($action -eq 'blocked') { return $action }
    # An older package also sees another source revision as drift. That alone does not authorize a downgrade.
    if ($action -in @('install', 'update', 'repair') -and (Test-AfyxKeepsNewer ([string]$state.Version) (Get-AvailableVersion $Id))) {
        Write-Host (Get-AfyxKeepsNewerText $Label $state.Version (Get-AvailableVersion $Id))
        $action = 'skip'
    }
    $allowed = switch ($state.State) {
        'NOT INSTALLED' {
            $legacyPath = Join-Path $SkillsRoot ($Id -replace '^afyx-', '')
            if (Test-Path -LiteralPath $legacyPath) { @('install', 'adopt', 'skip') } else { @('install', 'skip') }
        }
        'HEALTHY' { @('update', 'downgrade', 'repair', 'adopt', 'skip') }
        { $_ -in @('INCOMPLETE', 'INVALID', 'DRIFTED') } { @('repair', 'skip') }
        'UNKNOWN' { @('adopt', 'skip') }
        default { @('skip') }
    }
    if ($action -notin $allowed) { throw "$Label state $($state.State) does not permit '$action' (allowed: $($allowed -join ', '))." }
    return $action
}

function Resolve-ComponentAction([string]$Id, [string]$Label) {
    if ($Id -eq 'codex-usage-tracking' -or $Id -eq 'afyx-usage-intelligence') {
        if ('codex' -notin $Provider) { return 'skip' }
        if ($InstallUsageTracker) {
            $state = if ($componentStates.ContainsKey($Id)) { $componentStates[$Id] } elseif ($componentStates.ContainsKey('afyx-usage-intelligence')) { $componentStates['afyx-usage-intelligence'] } else { $componentStates['codex-usage-tracking'] }
            if ($state -and $state.State -eq 'NOT INSTALLED') { return 'install' }
            if ($state -and $state.State -in @('INCOMPLETE', 'INVALID', 'DRIFTED')) { return 'repair' }
            return 'update'
        }
        if ($SkipUsageTracker) { return 'skip' }
    }
    return Get-ComponentAction $Id $Label
}

function Test-SkillManifest([string]$SkillDirectory) {
    $manifest = Join-Path $SkillDirectory 'SKILL.md'
    if (-not (Test-Path -LiteralPath $manifest -PathType Leaf)) { return $false }
    return (Get-Content -LiteralPath $manifest -TotalCount 1 -Encoding utf8) -eq '---'
}

function Read-ReplaceChoice([string]$Label) {
    if ($Force) { return 'Replace' }
    if ($WhatIfPreference -or $env:CI -or -not $terminal.Interactive) { return 'Skip' }
    do { $answer = (Read-Host "$Label [S] Skip / [R] Replace [S]").Trim() } until ($answer -match '(?i)^(|s|skip|r|replace)$')
    if ($answer -match '(?i)^(r|replace)$') { return 'Replace' }
    return 'Skip'
}

function Read-InstallChoice([string]$Label) {
    if ($WhatIfPreference -or $env:CI -or -not $terminal.Interactive) { return $false }
    do { $answer = (Read-Host "$Label [Y/N] [N]").Trim() } until ($answer -match '(?i)^(|y|yes|n|no)$')
    return $answer -match '(?i)^(y|yes)$'
}

function Install-ManagedSkillSafely([string]$Component, [string]$Name, [string]$Source, [string]$Target, [bool]$ReplaceExisting, [string]$InstallRoot = $SkillsRoot, [bool]$AuthorizeRepair = $false) {
    if ((Test-Path -LiteralPath $Target) -and -not $ReplaceExisting) { return 'skipped' }
    if ($ReplaceExisting) {
        $installedVersion = Get-AfyxSkillVersion -Directory $Target
        $packageVersion = Get-AfyxSkillVersion -Directory $Source
        if (Test-AfyxKeepsNewer $installedVersion $packageVersion) {
            Write-Host (Get-AfyxKeepsNewerText "$Name [$InstallRoot]" $installedVersion $packageVersion)
            return 'skipped'
        }
    }
    if ($WhatIfPreference) { Write-Host "WhatIf: would stage and install $Name at $Target"; return 'planned' }
    $progressOperation = "skill:$Component`:$([guid]::NewGuid().ToString('N'))"
    Write-AfyxInstallerProgress -OperationId $progressOperation -ComponentId $Component -Phase install -State running -Message "Installing $Name"
    Assert-AfyxSkillTarget -SkillsRoot $InstallRoot -Target $Target
    $parent = Split-Path -Parent $Target
    New-Item -ItemType Directory -Force -Path $parent | Out-Null
    $stage = Join-Path $parent ".$((Split-Path -Leaf $Target))-stage-$([guid]::NewGuid().ToString('N'))"
    try {
        Copy-Item -LiteralPath $Source -Destination $stage -Recurse -Force -ErrorAction Stop
        if (-not (Test-SkillManifest $stage)) { throw "$Name staged manifest is invalid." }
        $planRepair = $controlPlan -and @($controlPlan.Components | Where-Object { $_.Id -eq $Component -and $_.Repair -eq 'REPAIR' }).Count -eq 1
        $authorized = $Force -or $componentActions.ContainsKey($Component) -or $planRepair -or $AuthorizeRepair
        Install-AfyxSkillTransaction -SkillsRoot $InstallRoot -Component $Component -Name $Name -Stage $stage -Target $Target -Owner afyx -Version (Get-AfyxSkillVersion -Directory $Source) -AuthorizeUnproven:$authorized
        Write-AfyxInstallerProgress -OperationId $progressOperation -ComponentId $Component -Phase install -State completed -Message "Installed $Name; final verification pending"
    } catch {
        Write-AfyxInstallerProgress -OperationId $progressOperation -ComponentId $Component -Phase install -State failed -Message "Installation failed: $Name; inspect diagnostic logs"
        throw
    } finally {
        if (Test-Path -LiteralPath $stage) { Remove-Item -LiteralPath $stage -Recurse -Force -ErrorAction SilentlyContinue }
    }
    return $(if ($ReplaceExisting) { 'replaced' } else { 'installed' })
}

function Adopt-LegacySkillSafely([string]$Component, [string]$Name, [string]$Target) {
    $resolvedTarget = $Target
    $resolvedComponent = $Component
    $leaf = Split-Path -Leaf $resolvedTarget
    if ($leaf -ne $Component -and ($leaf -eq ($Component -replace '^afyx-', '') -or "afyx-$leaf" -eq $Component)) {
        $resolvedComponent = $leaf
    }
    elseif (-not (Test-Path -LiteralPath $resolvedTarget)) {
        $legacyName = $Component -replace '^afyx-', ''
        $legacyTarget = Join-Path (Split-Path -Parent $Target) $legacyName
        if (Test-Path -LiteralPath $legacyTarget) {
            $resolvedTarget = $legacyTarget
            $resolvedComponent = $legacyName
        }
    }
    $contract = @(Get-AfyxComponentContract | Where-Object { $_.id -eq $Component -or $_.id -eq "afyx-$Component" })[0]
    $legacyVersion = if ($contract.PSObject.Properties['legacy_version']) { [string]$contract.legacy_version } else { '' }
    $legacyDigest = if ($contract.PSObject.Properties['legacy_content_digest']) { [string]$contract.legacy_content_digest } else { '' }
    $repository = if ($contract.PSObject.Properties['source']) { [string]$contract.source } else { '' }
    $revision = if ($contract.PSObject.Properties['source_revision']) { [string]$contract.source_revision } else { '' }
    $current = Get-AfyxSkillOwnership -Target $resolvedTarget -Component $resolvedComponent -ExpectedOwner ([string]$contract.ownership)
    if ($current -in @('AFYX_OWNED_UNMODIFIED', 'EXTERNAL_UPSTREAM')) { return 'already adopted' }
    $provenance = Get-AfyxLegacySkillProvenance -Target $resolvedTarget -Component $resolvedComponent -Owner ([string]$contract.ownership) `
        -LegacyVersion $legacyVersion -LegacyContentSha256 $legacyDigest -SourceRepository $repository -SourceRevision $revision
    if ($provenance -ne 'MATCH') { throw "Refusing to adopt $Name because legacy provenance is $provenance." }
    if ($WhatIfPreference) { Write-Host "WhatIf: would adopt verified legacy $Name at $resolvedTarget after durable backup"; return 'planned adoption' }
    return Adopt-AfyxLegacySkill -SkillsRoot $SkillsRoot -Target $resolvedTarget -Component $resolvedComponent -Owner ([string]$contract.ownership) `
        -Version $legacyVersion -LegacyVersion $legacyVersion -LegacyContentSha256 $legacyDigest `
        -SourceRepository $repository -SourceRevision $revision
}

if (-not (Test-SkillManifest $bundledEfficientCoding)) { throw 'Bundled Efficient Coding is invalid or missing.' }
if (-not (Test-SkillManifest $bundledOdooEngineering)) { throw 'Bundled Odoo Engineering is invalid or missing.' }
if (-not (Test-SkillManifest $bundledEngineeringExpert)) { throw 'Bundled Afyx Engineering Expert is invalid or missing.' }
if (-not (Test-SkillManifest $bundledUiArchitect)) { throw 'Bundled Afyx UI Architect is invalid or missing.' }
if (-not (Test-Path -LiteralPath $graphMetadataPath -PathType Leaf)) { throw 'Bundled Afyx Graph metadata is missing.' }
if (-not (Test-Path -LiteralPath $contextMetadataPath -PathType Leaf)) { throw 'Bundled Afyx Context metadata is missing.' }

$componentLabels = [ordered]@{
    'afyx-efficient-coding' = 'Afyx Efficient Coding'
    'afyx-odoo-engineering' = 'Afyx Odoo Engineering'
    'afyx-engineering-expert' = 'Afyx Engineering Expert'
    'afyx-ui-architect' = 'Afyx UI Architect'
    'afyx-graph' = 'Afyx Graph'
    'afyx-context' = 'Afyx Context Engine'
    'afyx-forge' = 'Afyx Forge Core'
    'afyx-usage-intelligence' = 'Afyx Usage Intelligence'
}
$actionDecisions = [ordered]@{}
if ($controlPlan) {
    foreach ($decision in $componentLabels.GetEnumerator()) {
        $actionDecisions[$decision.Key] = Resolve-ComponentAction ([string]$decision.Key) ([string]$decision.Value)
    }
    $actionDecisions['efficient-coding'] = $actionDecisions['afyx-efficient-coding']
    $actionDecisions['odoo-engineering'] = $actionDecisions['afyx-odoo-engineering']
    $actionDecisions['codex-usage-tracking'] = $actionDecisions['afyx-usage-intelligence']
}

if ($PlanJson -or $ExpectedPlan) {
    $planRows = @()
    foreach ($component in (Get-AfyxComponentContract)) {
        $id = [string]$component.id
        $state = $componentStates[$id]
        $item = @($controlPlan.Components | Where-Object { $_.Id -eq $id })[0]
        $planRows += [ordered]@{
            id = $id; name = [string]$component.name; type = [string]$component.type
            currentState = [string]$state.State
            # Match Resolve-ComponentAction: the Codex-only toolset is not a
            # desired install when no Codex provider was selected or it is OFF.
            desired = [bool]$item.Desired -and ($id -notin @('codex-usage-tracking', 'afyx-usage-intelligence') -or ('codex' -in $Provider -and -not $SkipUsageTracker))
            backendAction = [string]$actionDecisions[$id]; target = [string]$state.Path
            ownership = [string]$item.ActualOwnership; version = [string]$state.Version
            availableVersion = Get-AvailableVersion $id
            compatibility = $(if ($item.Drift -eq 'NOT_APPLICABLE') { 'NOT SUPPORTED' } else { 'SUPPORTED' })
            detail = [string]$state.Detail
        }
    }
    $configurationPaths = @()
    if (-not $SkipProviderConfiguration) {
        if ('codex' -in $Provider) { $configurationPaths += (Join-Path $codexHome 'config.toml') }
        if ('antigravity' -in $Provider -and $ProviderScope -eq 'global') { $configurationPaths += (Join-Path $GeminiHome 'config\mcp_config.json') }
        if ('claude' -in $Provider) { $configurationPaths += $(if ($ProviderScope -eq 'workspace') { Join-Path $WorkspaceRoot '.mcp.json' } else { Join-Path $(if ($ClaudeConfigDir) { $ClaudeConfigDir } else { $env:USERPROFILE }) '.claude.json' }) }
    }
    $planInput = [ordered]@{ preset = $Preset; providers = ($Provider -join ','); scope = $ProviderScope
        configureProviders = -not [bool]$SkipProviderConfiguration; workspaceRoot = $WorkspaceRoot
        sourceRoot = $packageRoot; platform = 'windows'; components = $planRows
        configurationPaths = $configurationPaths; expectedFingerprint = $ExpectedPlan }
    $planInput.blockers = @()
    $planInput.additionalTargets = @()
    foreach ($root in @($SkillsRoot) + @($additionalSkillRoots)) {
        foreach ($item in @($controlPlan.Components | Where-Object { $_.Desired })) {
            if ($item.Id -in @('afyx-efficient-coding', 'afyx-odoo-engineering', 'afyx-engineering-expert', 'afyx-ui-architect', 'efficient-coding', 'odoo-engineering') -or
                (-not $SkipProviderConfiguration -and $item.Id -in @('afyx-context', 'afyx-forge'))) {
                $planInput.additionalTargets += [ordered]@{ id = $item.Id; type = 'skill'; target = (Join-Path $root $item.Id) }
            }
        }
    }
    if (-not $SkipProviderConfiguration -and $Provider.Count) {
        $planInput.additionalTargets += [ordered]@{ id = 'afyx-host-bridge'; type = 'runtime'; target = $HostBridgeRuntimeRoot }
    }
    if (-not (Get-Command git -ErrorAction SilentlyContinue)) { $planInput.blockers += 'Git is required by the installer.' }
    if ($actionDecisions['afyx-graph'] -notin @('skip', 'blocked') -and -not (Test-AfyxGraphNodeVersion ((& node --version 2>$null) -join ' '))) { $planInput.blockers += "Afyx Graph requires $AfyxGraphNodeRequirement." }
    if ($PSVersionTable.PSVersion.Major -lt 7 -and [string]$actionDecisions['afyx-usage-intelligence'] -notin @('skip', 'blocked')) { $planInput.blockers += 'Afyx Usage Intelligence requires PowerShell 7.' }
    if (-not $SkipProviderConfiguration) {
        if ('codex' -in $Provider -and -not ($codexCommandDetected -or $vscodeExtensionDetected)) { $planInput.blockers += 'Selected Codex host is unavailable.' }
        if ('antigravity' -in $Provider -and -not ($antigravityCommandDetected -or $antigravityIdeDetected)) { $planInput.blockers += 'Selected Antigravity host is unavailable.' }
        if ('antigravity' -in $Provider -and $ProviderScope -eq 'workspace' -and -not $SkipGraphMcp) { $planInput.blockers += 'PROVIDER_SCOPE_UNSUPPORTED: Antigravity MCP registration only supports global scope (~/.gemini/config/mcp_config.json).' }
        if ('claude' -in $Provider -and -not ($claudeCommandDetected -or $claudeVsCodeDetected)) { $planInput.blockers += 'Selected Claude Code host is unavailable.' }
    }
    $previousOutputEncoding = $OutputEncoding
    try {
        $OutputEncoding = [Text.UTF8Encoding]::new($false)
        $planOutput = $planInput | ConvertTo-Json -Depth 8 -Compress | & node (Join-Path $packageRoot 'scripts\afyx-install-contract.mjs') plan
        if ($LASTEXITCODE -ne 0) { throw 'PLAN_CHANGED or backend plan could not be created; review a new plan before applying.' }
    } finally { $OutputEncoding = $previousOutputEncoding }
    if ($PlanJson) { Write-Output $planOutput; return }
}

$codexCliDetected = [bool]$codexCommandDetected
$graphMetadata = Get-Content -Raw -LiteralPath $graphMetadataPath | ConvertFrom-Json
$distProductPath = Join-Path $packageRoot 'afyx-graph\engine\scripts\distribution-product.json'
$graphReleaseChannel = if (Test-Path -LiteralPath $distProductPath -PathType Leaf) {
    (Get-Content -Raw -LiteralPath $distProductPath | ConvertFrom-Json).releaseChannel
} elseif ($graphMetadata.PSObject.Properties['release_channel']) {
    [string]$graphMetadata.release_channel
} else {
    'technical-alpha'
}
$states = [ordered]@{
    'Afyx Efficient Coding' = $(if ($componentStates.ContainsKey('afyx-efficient-coding')) { $componentStates['afyx-efficient-coding'].State } elseif ($componentStates.ContainsKey('efficient-coding')) { $componentStates['efficient-coding'].State } else { 'NOT INSTALLED' })
    'Afyx Odoo Engineering' = $(if ($componentStates.ContainsKey('afyx-odoo-engineering')) { $componentStates['afyx-odoo-engineering'].State } elseif ($componentStates.ContainsKey('odoo-engineering')) { $componentStates['odoo-engineering'].State } else { 'NOT INSTALLED' })
    'Afyx Engineering Expert' = $(if ($componentStates.ContainsKey('afyx-engineering-expert')) { $componentStates['afyx-engineering-expert'].State } else { 'NOT INSTALLED' })
    'Afyx UI Architect' = $(if ($componentStates.ContainsKey('afyx-ui-architect')) { $componentStates['afyx-ui-architect'].State } else { 'NOT INSTALLED' })
    'Afyx Graph' = $(if ($componentStates.ContainsKey('afyx-graph')) { $componentStates['afyx-graph'].State } else { 'NOT INSTALLED' })
    'Afyx Context Engine' = $(if ($componentStates.ContainsKey('afyx-context')) { $componentStates['afyx-context'].State } else { 'NOT INSTALLED' })
    'Afyx Forge Core' = $(if ($componentStates.ContainsKey('afyx-forge')) { $componentStates['afyx-forge'].State } else { 'NOT INSTALLED' })
    'Afyx Usage Intelligence' = $(if ($componentStates.ContainsKey('afyx-usage-intelligence')) { $componentStates['afyx-usage-intelligence'].State } elseif ($componentStates.ContainsKey('codex-usage-tracking')) { $componentStates['codex-usage-tracking'].State } else { 'NOT INSTALLED' })
}
Write-AfyxSection -Title 'Component Inventory' -Terminal $terminal
foreach ($entry in $states.GetEnumerator()) {
    $id = switch ($entry.Key) {
        'Afyx Efficient Coding' { 'afyx-efficient-coding' }
        'Efficient Coding' { 'afyx-efficient-coding' }
        'Afyx Odoo Engineering' { 'afyx-odoo-engineering' }
        'Odoo Engineering' { 'afyx-odoo-engineering' }
        'Afyx Engineering Expert' { 'afyx-engineering-expert' }
        'Afyx UI Architect' { 'afyx-ui-architect' }
        'Afyx Graph' { 'afyx-graph' }
        'Afyx Context Engine' { 'afyx-context' }
        'Afyx Forge Core' { 'afyx-forge' }
        default { 'afyx-usage-intelligence' }
    }
    $compState = if ($componentStates.ContainsKey($id)) { $componentStates[$id] } else { $null }
    $installed = if ($compState) { $compState.Version } else { $null }
    $available = Get-AvailableVersion $id
    $status = if ($entry.Value -eq 'HEALTHY' -and $installed -and $available -and (Compare-AfyxVersion $installed $available) -lt 0) { 'UPDATE AVAILABLE' }
        elseif ($entry.Value -eq 'HEALTHY') { 'HEALTHY' }
        elseif ($entry.Value -eq 'NOT INSTALLED') { 'NOT INSTALLED' }
        else { 'BLOCKED' }
    $ownership = if ($compState) { $compState.Ownership } else { 'none' }
    $detail = "installed=$(if ($installed) { $installed } else { 'n/a' }); available=$(if ($available) { $available } else { 'external/n/a' }); ownership=$ownership"
    Write-AfyxStatus -Status $status -Name $entry.Key -Detail $detail -Terminal $terminal
}
if ($controlPlan) {
    Write-AfyxSection -Title "Desired State Plan | $($controlPlan.Identity)" -Terminal $terminal
    foreach ($item in $controlPlan.Components) {
        $decidedAction = [string]$actionDecisions[[string]$item.Id]
        $planStatus = if ($decidedAction -eq 'blocked') { 'BLOCKED' }
            elseif ($decidedAction -ne 'skip') { 'PLANNED' }
            elseif ($item.Drift -eq 'IN_SYNC') { 'NO CHANGE' }
            elseif ($item.Drift -eq 'EXTRA') { 'EXTRA' }
            elseif ($item.Drift -eq 'ABSENT') { 'NOT_SELECTED' }
            else { 'SKIPPED' }
        $planDetail = "action=$decidedAction; desired=$($item.Desired); actual=$($item.ActualState); drift=$($item.Drift); ownership=$($item.ActualOwnership); repair=$($item.Repair)"
        if ($decidedAction -eq 'skip' -and $item.Desired -and $item.Id -in @('afyx-usage-intelligence', 'codex-usage-tracking') -and 'codex' -notin $Provider) { $planDetail += '; applies only when Codex is a selected provider' }
        if ($planStatus -eq 'EXTRA') { $planDetail += '; installed optional component is outside this desired preset and will be preserved' }
        Write-AfyxStatus -Status $planStatus -Name $item.Id -Detail $planDetail -Terminal $terminal
    }
}
Write-AfyxSection -Title 'Prerequisite Inventory' -Terminal $terminal
$gitVersion = try { (& git --version 2>$null) -join ' ' } catch { '' }
$nodeVersion = try { (& node --version 2>$null) -join ' ' } catch { '' }
$npmVersion = try { (& npm --version 2>$null) -join ' ' } catch { '' }
Write-AfyxStatus -Status HEALTHY -Name 'OS/architecture [REQUIRED]' -Detail (Get-AfyxPlatformDescription) -Terminal $terminal
Write-AfyxStatus -Status HEALTHY -Name 'Platform shell [REQUIRED]' -Detail "PowerShell $($PSVersionTable.PSVersion)" -Terminal $terminal
Write-AfyxStatus -Status $(if ($gitVersion) { 'HEALTHY' } else { 'BLOCKED' }) -Name 'Git [REQUIRED]' -Detail $(if ($gitVersion) { $gitVersion } else { 'missing; install Git for Windows from https://git-scm.com/' }) -Terminal $terminal
$codexRequired = -not $SkipProviderConfiguration -and ('codex' -in $Provider)
$codexStatus = if ($codexCliDetected) { 'HEALTHY' } elseif ($codexRequired) { 'BLOCKED' } elseif ($vscodeExtensionDetected) { 'HEALTHY' } else { 'SKIPPED' }
$codexLabel = if ($codexRequired) { 'Codex host [REQUIRED]' } else { 'Codex host [OPTIONAL / NOT_SELECTED]' }
$codexDetail = if ($codexCliDetected) { "native CLI detected ($($codexHost.Command))" } elseif ($codexRequired) { "$($codexHost.Detail) A VS Code extension does not provide native MCP configuration." } elseif ($vscodeExtensionDetected) { 'VS Code extension detected; native CLI not selected' } else { 'not detected; required only when selected' }
Write-AfyxStatus -Status $codexStatus -Name $codexLabel -Detail $codexDetail -Terminal $terminal
$antigravityRequired = -not $SkipProviderConfiguration -and ('antigravity' -in $Provider)
$antigravityLabel = if ($antigravityRequired) { 'Antigravity host [REQUIRED]' } else { 'Antigravity host [OPTIONAL / NOT_SELECTED]' }
Write-AfyxStatus -Status $(if ($antigravityCommandDetected) { 'HEALTHY' } elseif ($antigravityRequired) { 'BLOCKED' } else { 'SKIPPED' }) -Name $antigravityLabel -Detail $(if ($antigravityCommandDetected) { 'compatible CLI detected' } elseif ($antigravityIdeDetected) { 'IDE detected; compatible CLI required for automatic MCP registration' } else { 'not detected; required only when selected' }) -Terminal $terminal
$claudeRequired = -not $SkipProviderConfiguration -and ('claude' -in $Provider)
$claudeLabel = if ($claudeRequired) { 'Claude Code host [REQUIRED]' } else { 'Claude Code host [OPTIONAL / NOT_SELECTED]' }
$claudePrereqStatus = switch ($claudeAvailabilityState) {
    'CLI_AND_EXTENSION' { 'HEALTHY' }
    'CLI_AVAILABLE' { 'HEALTHY' }
    'EXTENSION_ONLY' { 'HEALTHY' }
    default { if ($claudeRequired) { 'BLOCKED' } else { 'SKIPPED' } }
}
$claudePrereqDetail = switch ($claudeAvailabilityState) {
    'CLI_AND_EXTENSION' { "native CLI and VS Code extension detected ($($claudeCommandDetected.Source))" }
    'CLI_AVAILABLE' { "native CLI detected ($($claudeCommandDetected.Source))" }
    'EXTENSION_ONLY' { 'VS Code extension detected — standalone CLI unavailable' }
    default { 'not detected; required only when selected' }
}
Write-AfyxStatus -Status $claudePrereqStatus -Name $claudeLabel -Detail $claudePrereqDetail -Terminal $terminal
Write-AfyxStatus -Status $(if (Test-AfyxGraphNodeVersion $nodeVersion) { 'HEALTHY' } elseif ($nodeVersion) { 'WARNING' } else { 'BLOCKED' }) -Name 'Node.js >=22.13.0 (Context: >=22.5.0) [COMPONENT_REQUIRED:Graph/Context]' -Detail $(if (Test-AfyxGraphNodeVersion $nodeVersion) { $nodeVersion } elseif ($nodeVersion) { "$nodeVersion; Afyx Graph requires $AfyxGraphNodeRequirement" } else { 'missing; install from https://nodejs.org/ before selecting Graph or Context' }) -Terminal $terminal
Write-AfyxStatus -Status $(if ($npmVersion) { 'HEALTHY' } else { 'SKIPPED' }) -Name 'npm [BUILD_ONLY:Afyx Graph]' -Detail $(if ($npmVersion) { $npmVersion } else { 'missing; needed only for automatic local fallback' }) -Terminal $terminal
Write-AfyxStatus -Status HEALTHY -Name 'Archive/checksum [COMPONENT_REQUIRED:Afyx Graph]' -Detail 'Expand-Archive + Get-FileHash available' -Terminal $terminal
$sourceIsCheckout = $gitVersion -and (Test-Path -LiteralPath (Join-Path $packageRoot '.git'))
$sourceBranch = if ($sourceIsCheckout) { Invoke-AfyxGitProbe @('branch', '--show-current') } else { 'PACKAGED' }
$sourceCommit = if ($sourceIsCheckout) { Invoke-AfyxGitProbe @('rev-parse', 'HEAD') } elseif (Test-Path -LiteralPath (Join-Path $packageRoot '.afyx-source-revision') -PathType Leaf) { (Get-Content -Raw -LiteralPath (Join-Path $packageRoot '.afyx-source-revision')).Trim() } else { 'unavailable' }
$sourceDirty = if ($sourceIsCheckout) { [bool](Invoke-AfyxGitProbe @('status', '--porcelain')) } else { $false }
if (-not $sourceBranch) { $sourceBranch = 'DETACHED' }
Write-AfyxStatus -Status $(if ($sourceDirty) { 'WARNING' } else { 'HEALTHY' }) -Name 'Source identity' -Detail "branch=$sourceBranch; commit=$sourceCommit; dirty=$sourceDirty; channel=$graphReleaseChannel" -Terminal $terminal
Write-AfyxSection -Title 'Provider Plan' -Terminal $terminal
if ($SkipProviderConfiguration) { Write-AfyxStatus -Status SKIPPED -Name 'Provider configuration' -Detail 'skipped explicitly; no provider configuration will change' -Terminal $terminal }
foreach ($providerId in $Provider) {
    $providerRecord = @($providerRegistry | Where-Object { $_.provider -eq $providerId })[0]
    $detected = if ($providerId -eq 'codex') { [bool]$codexCommandDetected }
        elseif ($providerId -eq 'antigravity') { [bool]$antigravityCommandDetected }
        else { $claudeAvailabilityState -ne 'UNAVAILABLE' }
    $configPath = if ($providerId -eq 'codex') { Join-Path $codexHome 'config.toml' }
        elseif ($providerId -eq 'antigravity' -and $ProviderScope -eq 'workspace') { 'UNSUPPORTED (Antigravity MCP requires global ~/.gemini/config/mcp_config.json)' }
        elseif ($providerId -eq 'antigravity') { Join-Path $GeminiHome 'config\mcp_config.json' }
        elseif ($ProviderScope -eq 'workspace') { Join-Path $WorkspaceRoot '.mcp.json' }
        elseif ($ClaudeConfigDir) { Join-Path $ClaudeConfigDir '.claude.json' }
        else { Join-Path $env:USERPROFILE '.claude.json' }
    $effectiveScope = if ($providerId -eq 'codex') { 'global' } else { $ProviderScope }
    $providerPlanStatus = if (-not $detected -or ($providerId -eq 'antigravity' -and $ProviderScope -eq 'workspace' -and -not $SkipGraphMcp)) { 'BLOCKED' } else { 'PLANNED' }
    Write-AfyxStatus -Status $providerPlanStatus -Name $providerRecord.name -Detail "detected=$detected; scope=$effectiveScope; capabilities=$($providerRecord.capabilities); planned-config=$configPath" -Terminal $terminal
    if ($providerId -eq 'antigravity') {
        $plannedSkills = if ($ProviderScope -eq 'workspace') { Join-Path $WorkspaceRoot '.agents\skills' }
            else { @((Join-Path $GeminiHome 'config\skills'), (Join-Path $GeminiHome 'antigravity-cli\skills')) -join ';' }
        Write-AfyxStatus -Status PLANNED -Name 'Antigravity skills' -Detail $plannedSkills -Terminal $terminal
    } elseif ($providerId -eq 'claude') {
        $plannedSkills = if ($ProviderScope -eq 'workspace') { Join-Path $WorkspaceRoot '.claude\skills' } else { Join-Path $ClaudeHome 'skills' }
        Write-AfyxStatus -Status PLANNED -Name 'Claude Code skills' -Detail $plannedSkills -Terminal $terminal
    }
}
$graphState = $states['Afyx Graph']
$graphAction = if ($ValidateOnly) { 'skip' } elseif ($controlPlan) { [string]$actionDecisions['afyx-graph'] } else { Resolve-ComponentAction 'afyx-graph' 'Afyx Graph' }
$contextAction = if ($ValidateOnly) { 'skip' } elseif ($controlPlan) { [string]$actionDecisions['afyx-context'] } else { Resolve-ComponentAction 'afyx-context' 'Afyx Context Engine' }
$forgeAction = if ($ValidateOnly) { 'skip' } elseif ($controlPlan) { [string]$actionDecisions['afyx-forge'] } else { Resolve-ComponentAction 'afyx-forge' 'Afyx Forge Core' }
$providerTool = Join-Path $packageRoot 'scripts\afyx-provider-integration.mjs'
$hostBridgeLifecycle = Join-Path $packageRoot 'scripts\afyx-host-bridge-lifecycle.mjs'
$nodeCommand = Get-Command node -ErrorAction SilentlyContinue
$plannedProviderEntry = Join-Path $graphRuntimeRoot 'current\lib\dist\bin\afyx-graph.js'
$providerMcpRequested = -not $SkipGraphMcp -and -not $SkipProviderConfiguration -and $Provider.Count -and `
    ($graphAction -ne 'skip' -or (Test-Path -LiteralPath $plannedProviderEntry -PathType Leaf))
function Get-AfyxProviderArguments([string]$Entry) {
    $arguments = @($providerTool, '--providers', ($Provider -join ','), '--scope', $ProviderScope,
        '--workspace-root', $WorkspaceRoot, '--gemini-home', $GeminiHome, '--codex-home', $codexHome,
        '--node', $nodeCommand.Source, '--entry', $Entry)
    if ($codexCommandDetected) { $arguments += @('--codex', $codexCommandDetected.Source) }
    if ($claudeCommandDetected) { $arguments += @('--claude', $claudeCommandDetected.Source) }
    elseif ($claudeVsCodeDetected) { $arguments += @('--claude-extension') }
    if ($ClaudeConfigDir) { $arguments += @('--claude-config-dir', $ClaudeConfigDir) }
    if ($ProviderScope -eq 'workspace' -and $PortableWorkspace) { $arguments += '--portable-workspace' }
    return $arguments
}
function Get-AfyxWorkflowProviderArguments([string]$Entry, [string[]]$TargetProviders) {
    $arguments = @($providerTool, '--providers', ($TargetProviders -join ','), '--scope', $ProviderScope,
        '--workspace-root', $WorkspaceRoot, '--gemini-home', $GeminiHome, '--codex-home', $codexHome,
        '--node', $nodeCommand.Source, '--entry', $Entry, '--server', 'afyx_workflow', '--mode', 'workflow',
        '--tool', 'afyx_workflow', '--install-root', $AfyxInstallRoot, '--authorize', 'afyx-graph,afyx-context')
    if ($codexCommandDetected) { $arguments += @('--codex', $codexCommandDetected.Source) }
    if ($claudeCommandDetected) { $arguments += @('--claude', $claudeCommandDetected.Source) }
    elseif ($claudeVsCodeDetected) { $arguments += @('--claude-extension') }
    if ($ClaudeConfigDir) { $arguments += @('--claude-config-dir', $ClaudeConfigDir) }
    if ($ProviderScope -eq 'workspace' -and $PortableWorkspace) { $arguments += '--portable-workspace' }
    return $arguments
}
if (-not $ValidateOnly -and -not $SkipProviderConfiguration -and -not $SkipGraphMcp -and 'antigravity' -in $Provider -and $ProviderScope -eq 'workspace') {
    throw 'PROVIDER_SCOPE_UNSUPPORTED: Antigravity MCP registration only supports global scope (~/.gemini/config/mcp_config.json); workspace MCP (.agents/mcp_config.json) is not discovered by Antigravity. Use -ProviderScope global for Antigravity MCP, or -SkipGraphMcp for workspace-only skills.'
}
if (-not $ValidateOnly -and $providerMcpRequested -and $nodeCommand -and ('codex' -notin $Provider -or $codexCliDetected)) {
    $preflightArguments = Get-AfyxProviderArguments $plannedProviderEntry
    $preflightJson = (& $nodeCommand.Source @preflightArguments 2>$null) -join ''
    try { $preflightResult = $preflightJson | ConvertFrom-AfyxJson -Depth 20 }
    catch { throw "Provider preflight did not return valid JSON: $preflightJson" }
    if (-not $preflightResult -or -not $preflightResult.PSObject.Properties['providers']) {
        throw "Provider preflight result missing 'providers': $preflightJson"
    }
    $preflightBlocked = @($preflightResult.providers | Where-Object {
        $_.status -in @('BLOCKED', 'INCOMPATIBLE') -and
        -not ($_.reason -in @('GRAPH_RUNTIME_UNAVAILABLE', 'MCP_RUNTIME_UNAVAILABLE') -and $graphAction -ne 'skip')
    })
    foreach ($blocked in $preflightBlocked) {
        if ($blocked.status -eq 'INCOMPATIBLE') { throw "Provider scope is incompatible: $($blocked.provider) ($($blocked.reason))." }
        throw "Provider preflight blocked before mutation: $($blocked.provider) ($($blocked.reason))."
    }
}

if ($ValidateOnly) {
    [pscustomobject]@{
        BundledEfficientCoding = Test-SkillManifest $bundledEfficientCoding
        InstalledEfficientCoding = ($states['Afyx Efficient Coding'] -eq 'HEALTHY' -or $states['Efficient Coding'] -eq 'HEALTHY')
        EfficientCodingState = $(if ($states['Afyx Efficient Coding']) { $states['Afyx Efficient Coding'] } else { $states['Efficient Coding'] })
        EfficientCodingVersion = $(if ($componentStates.ContainsKey('afyx-efficient-coding')) { $componentStates['afyx-efficient-coding'].Version } elseif ($componentStates.ContainsKey('efficient-coding')) { $componentStates['efficient-coding'].Version } else { '' })
        BundledOdooEngineering = Test-SkillManifest $bundledOdooEngineering
        InstalledOdooEngineering = ($states['Afyx Odoo Engineering'] -eq 'HEALTHY' -or $states['Odoo Engineering'] -eq 'HEALTHY')
        OdooEngineeringState = $(if ($states['Afyx Odoo Engineering']) { $states['Afyx Odoo Engineering'] } else { $states['Odoo Engineering'] })
        OdooEngineeringVersion = $(if ($componentStates.ContainsKey('afyx-odoo-engineering')) { $componentStates['afyx-odoo-engineering'].Version } elseif ($componentStates.ContainsKey('odoo-engineering')) { $componentStates['odoo-engineering'].Version } else { '' })
        BundledAfyxEngineeringExpert = Test-SkillManifest $bundledEngineeringExpert
        InstalledAfyxEngineeringExpert = $states['Afyx Engineering Expert'] -eq 'HEALTHY'
        AfyxEngineeringExpertState = $states['Afyx Engineering Expert']
        AfyxEngineeringExpertVersion = $(if ($componentStates.ContainsKey('afyx-engineering-expert')) { $componentStates['afyx-engineering-expert'].Version } else { '' })
        BundledAfyxUiArchitect = Test-SkillManifest $bundledUiArchitect
        InstalledAfyxUiArchitect = $states['Afyx UI Architect'] -eq 'HEALTHY'
        AfyxUiArchitectState = $states['Afyx UI Architect']
        AfyxUiArchitectVersion = $(if ($componentStates.ContainsKey('afyx-ui-architect')) { $componentStates['afyx-ui-architect'].Version } else { '' })
        BundledAfyxGraphSource = Test-Path -LiteralPath (Join-Path $packageRoot 'afyx-graph\engine\package.json')
        InstalledAfyxGraph = $states['Afyx Graph'] -eq 'HEALTHY'
        AfyxGraphState = $states['Afyx Graph']
        AfyxGraphVersion = $graphMetadata.product_version
        AfyxGraphRuntimeRoot = $graphRuntimeRoot
        BundledAfyxContextSource = Test-Path -LiteralPath (Join-Path $packageRoot 'afyx-context\package.json')
        InstalledAfyxContext = $states['Afyx Context Engine'] -eq 'HEALTHY'
        AfyxContextState = $states['Afyx Context Engine']
        AfyxContextVersion = (Get-Content -Raw -LiteralPath $contextMetadataPath | ConvertFrom-Json).product_version
        AfyxContextRuntimeRoot = $ContextRuntimeRoot
        BundledAfyxForgeSource = Test-Path -LiteralPath (Join-Path $packageRoot 'afyx-forge\afyx-forge.json')
        InstalledAfyxForge = $states['Afyx Forge Core'] -eq 'HEALTHY'
        AfyxForgeState = $states['Afyx Forge Core']
        AfyxForgeVersion = (Get-Content -Raw -LiteralPath $forgeMetadataPath | ConvertFrom-Json).product_version
        AfyxForgeRuntimeRoot = $ForgeRuntimeRoot
        InstalledUsageTracker = ($states['Afyx Usage Intelligence'] -eq 'HEALTHY' -or $states['Usage Tracking'] -eq 'HEALTHY')
        UsageTrackerState = $(if ($states['Afyx Usage Intelligence']) { $states['Afyx Usage Intelligence'] } else { $states['Usage Tracking'] })
        CodexCliDetected = $codexCliDetected
        VsCodeExtensionDetected = $vscodeExtensionDetected
        ControlPlanIdentity = if ($controlPlan) { $controlPlan.Identity } else { 'LEGACY_INTERACTIVE' }
        ControlPlanDrift = if ($controlPlan) { @($controlPlan.Components | Where-Object { $_.Desired -and $_.Drift -ne 'IN_SYNC' -and $_.Drift -ne 'NOT_APPLICABLE' }).Count } else { 0 }
    } | Format-List
    exit 0
}

if ($controlPlan) {
    $blockedPlanItems = @($controlPlan.Components | Where-Object { $_.Desired -and $_.Repair -eq 'BLOCKED' })
    if ($blockedPlanItems.Count) {
        $blockedSummary = ($blockedPlanItems | ForEach-Object { "$($_.Id):$($_.Drift):$($_.ActualOwnership)" }) -join ', '
        throw "Desired-state plan is blocked before mutation: $blockedSummary"
    }
}

if (-not $SkipProviderConfiguration -and 'codex' -in $Provider -and -not $codexCliDetected) { throw "Selected Codex MCP integration requires a native Codex CLI. $($codexHost.Detail)" }
if (-not $SkipProviderConfiguration -and 'antigravity' -in $Provider -and -not $agyCommandDetected -and -not (Get-Command antigravity -ErrorAction SilentlyContinue)) { throw 'Selected Antigravity provider host was not detected.' }
if (-not $SkipProviderConfiguration -and 'claude' -in $Provider -and $claudeAvailabilityState -eq 'UNAVAILABLE') { throw 'Selected Claude Code provider host was not detected.' }
if ($providerMcpRequested -and -not $nodeCommand) { throw 'Node.js is required for selected provider MCP configuration.' }
if (-not (Get-Command git -ErrorAction SilentlyContinue)) { throw 'Git is required for Afyx source validation and lifecycle updates.' }
if ($graphAction -ne 'skip' -and -not (Test-AfyxGraphNodeVersion $nodeVersion)) {
    throw "REQUIRED: Afyx Graph requires $AfyxGraphNodeRequirement; found $(if ($nodeVersion) { $nodeVersion } else { 'none' }). Nothing was changed. Install it from https://nodejs.org/, or choose a selection without Graph, such as -Preset minimal."
}
# The tracker is the last stage. Without this check Windows PowerShell 5.1 fails there, with everything else installed and no receipt.
$usagePlanned = if ($controlPlan) { [string]$actionDecisions['afyx-usage-intelligence'] }
    elseif ($InstallUsageTracker -or $Force -or $UpdateInstalled -or $componentActions.ContainsKey('afyx-usage-intelligence')) { Resolve-ComponentAction 'afyx-usage-intelligence' 'Usage Tracking' }
    else { 'skip' }
if ($PSVersionTable.PSVersion.Major -lt 7 -and $usagePlanned -notin @('skip', 'blocked')) {
    throw "REQUIRED: Afyx Usage Intelligence requires PowerShell 7; this is $($PSVersionTable.PSVersion). Nothing was changed. Install it from https://aka.ms/powershell and run this command in pwsh, or choose a selection without it, such as -Preset minimal."
}

if ($graphAction -ne 'skip') {
    $graphReleaseCandidates = @(
        (Join-Path $packageRoot 'afyx-graph\engine\release\afyx-graph-win32-x64.zip'),
        (Join-Path $packageRoot "afyx-graph\engine\release\afyx-graph-v$($graphMetadata.product_version)-win32-x64.zip"),
        (Join-Path $packageRoot "afyx-graph\release\afyx-graph-v$($graphMetadata.product_version)-win32-x64.zip"),
        (Join-Path $packageRoot 'afyx-graph\release\afyx-graph-win32-x64.zip')
    )
    $hasReleaseCache = [bool](@($graphReleaseCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf }).Count)
    if (-not $hasReleaseCache) {
        $resolverScript = Join-Path $packageRoot 'scripts\resolve-git-release-artifacts.mjs'
        if ((Test-Path -LiteralPath $resolverScript -PathType Leaf) -and (Get-Command node -ErrorAction SilentlyContinue)) {
            & node $resolverScript 2>$null
            $hasReleaseCache = [bool](@($graphReleaseCandidates | Where-Object { Test-Path -LiteralPath $_ -PathType Leaf }).Count)
        }
    }
    if (-not $hasReleaseCache) {
        $gitCmd = Get-Command git -ErrorAction SilentlyContinue
        $tarCmd = Get-Command tar -ErrorAction SilentlyContinue
        $enginePackage = Join-Path $packageRoot 'afyx-graph\engine\package.json'
        if ($Offline) {
            if (-not (Test-Path -LiteralPath $enginePackage -PathType Leaf)) {
                throw "Afyx Graph installation is BLOCKED: release cache is absent and source engine is missing at $enginePackage."
            }
            if (-not $sourceIsCheckout -or -not $gitCmd -or -not $tarCmd) {
                throw "Afyx Graph installation is BLOCKED: offline installation requires a precompiled release cache or a clean Git checkout with tar."
            }
        }
        if ($sourceIsCheckout -and $gitCmd) {
            $gitStatus = & $gitCmd.Source -C $packageRoot status --porcelain -- afyx-graph 2>$null
            $graphSourceDirty = [bool]($gitStatus -join '')
            if ($graphSourceDirty -and -not $AllowDirtySource) {
                $headCommit = (& $gitCmd.Source -C $packageRoot rev-parse HEAD 2>$null).Trim()
                if (-not $headCommit -or $headCommit -notmatch '^[0-9a-f]{7,64}$') {
                    throw "Afyx Graph installation is BLOCKED: local afyx-graph source has uncommitted changes and HEAD commit is unavailable. Commit the changes or specify -AllowDirtySource for development builds."
                }
            }
        }
    }
}

if ($wizardMode) {
    Show-AfyxStep -Current 4 -Terminal $terminal
    Write-AfyxSection -Title 'Review Actual Planned Changes' -Terminal $terminal
    Write-AfyxStatus -Status INFO -Name 'Policy' -Detail 'Only AFYX-owned entries will be changed; state backup enables rollback' -Terminal $terminal
    Write-AfyxStatus -Status INFO -Name 'Target: Skills' -Detail $SkillsRoot -Terminal $terminal
    if ($graphAction -ne 'skip') {
        Write-AfyxStatus -Status INFO -Name 'Target: Afyx Graph' -Detail $graphRuntimeRoot -Terminal $terminal
    }
    if ($contextAction -ne 'skip') {
        Write-AfyxStatus -Status INFO -Name 'Target: Context' -Detail $ContextRuntimeRoot -Terminal $terminal
    }
    if ($forgeAction -ne 'skip') {
        Write-AfyxStatus -Status INFO -Name 'Target: Forge' -Detail $ForgeRuntimeRoot -Terminal $terminal
    }
    Write-AfyxStatus -Status INFO -Name 'Target: Host Bridge' -Detail $HostBridgeRuntimeRoot -Terminal $terminal
    $mutationPreview = @()
    foreach ($decision in $actionDecisions.GetEnumerator()) {
        if ([string]$decision.Value -eq 'skip') { continue }
        $mutationPreview += [pscustomobject]@{ Id = [string]$decision.Key; Action = [string]$decision.Value }
        Write-AfyxStatus -Status PLANNED -Name ([string]$decision.Key) -Detail ([string]$decision.Value) -Terminal $terminal
    }
    if (-not $SkipProviderConfiguration) {
        foreach ($providerId in $Provider) {
            $effectiveScope = if ($providerId -eq 'codex') { 'global' } else { $ProviderScope }
            Write-AfyxStatus -Status PLANNED -Name "$providerId provider" -Detail "scope=$effectiveScope; Afyx-owned entries only" -Terminal $terminal
        }
    }
    if (-not $mutationPreview.Count) { Write-AfyxStatus -Status 'NO CHANGE' -Name 'Components' -Detail 'selected component versions and ownership are already healthy' -Terminal $terminal }

    if (Test-AfyxDashboard -Terminal $terminal) {
        $terminal.DashboardState.Scroll[2] = 0
        Show-AfyxDashboard -Terminal $terminal -ForceFull
    }

    try {
        if (($mutationPreview.Count -or (-not $SkipProviderConfiguration -and $Provider.Count)) -and -not (Read-AfyxConfirmation -Prompt 'Apply the reviewed plan?' -Terminal $terminal)) {
            Write-AfyxStatus -Status SKIPPED -Name 'Installation cancelled' -Detail 'no configuration changes were made' -Terminal $terminal
            exit 0
        }
    } catch [System.OperationCanceledException] {
        Write-AfyxStatus -Status SKIPPED -Name 'Installation cancelled' -Detail 'no configuration changes were made' -Terminal $terminal
        exit 130
    }
}

function Invoke-AfyxInstallStage {
    param(
        [Parameter(Mandatory)][scriptblock]$Action,
        [Parameter(Mandatory)][string]$Stage,
        [string]$Description = ''
    )
    $progressComponent = switch ($Stage) {
        'Afyx Graph' { 'afyx-graph' }
        'Afyx Context Engine' { 'afyx-context' }
        'Afyx Forge Core' { 'afyx-forge' }
        'Usage Tracking' { 'afyx-usage-intelligence' }
        default { '' }
    }
    $progressId = "runtime:$([guid]::NewGuid().ToString('N'))"
    $progressPhase = if ($Description -match '^(update|repair|install)\b') { $Matches[1] } else { 'install' }
    $reportProgress = { param([string]$state)
        if ($env:AFYX_INSTALL_PROGRESS -eq '1') {
            Write-AfyxInstallerProgress -OperationId $progressId -ComponentId $progressComponent -Phase $progressPhase -State $state -Message "$Stage - $Description"
        }
    }
    & $reportProgress running
    if (-not $wizardMode -or -not $terminal.Ansi) {
        try {
            $global:LASTEXITCODE = 0
            $output = & $Action 2>&1
            $success = [bool]$? -and ($LASTEXITCODE -eq 0 -or $LASTEXITCODE -eq $null)
            $output | Out-Host
            & $reportProgress $(if ($success) { 'completed' } else { 'failed' })
            return $success
        } catch { & $reportProgress failed; throw }
    }
    $logRoot = Join-Path $AfyxInstallRoot 'logs'
    New-Item -ItemType Directory -Path $logRoot -Force | Out-Null
    $stageSlug = $Stage -replace '[^a-zA-Z0-9_-]', '_'
    $logFile = Join-Path $logRoot ("installer-$stageSlug-$([guid]::NewGuid().ToString('N')).log")
    $detailStart = if ($Description) { "$Description; log: $logFile" } else { "in progress; log: $logFile" }
    Write-AfyxStatus -Status PLANNED -Name $Stage -Detail $detailStart -Terminal $terminal
    $failure = $null
    $global:LASTEXITCODE = 0
    try {
        & $Action *> $logFile
        $success = [bool]$? -and ($LASTEXITCODE -eq 0 -or $LASTEXITCODE -eq $null)
    } catch {
        $failure = $_
        $success = $false
    }
    if (-not $success) {
        $lastLogLines = @(
            if (Test-Path -LiteralPath $logFile) {
                Get-Content -LiteralPath $logFile -Tail 10 | Where-Object { $_ -match '\S' }
            }
        )
        $tailSummary = if ($lastLogLines.Count) { $lastLogLines[-1] } else { '' }
        $diagMsg = if ($failure) { $failure.Exception.Message } elseif ($tailSummary) { $tailSummary } else { "Process exited with code $LASTEXITCODE" }
        & $reportProgress failed
        Write-AfyxStatus -Status FAILED -Name $Stage -Detail "$diagMsg; log: $logFile" -Terminal $terminal
        if ($failure) { throw $failure }
        else { throw "$Stage failed: $diagMsg (log: $logFile)" }
    } else {
        & $reportProgress completed
        Write-AfyxStatus -Status HEALTHY -Name $Stage -Detail "completed successfully" -Terminal $terminal
    }
    return $success
}

if ($wizardMode) { Show-AfyxStep -Current 5 -Terminal $terminal }

if ($ExpectedPlan) {
    $previousOutputEncoding = $OutputEncoding
    try {
        $OutputEncoding = [Text.UTF8Encoding]::new($false)
        $null = $planInput | ConvertTo-Json -Depth 8 -Compress | & node (Join-Path $packageRoot 'scripts\afyx-install-contract.mjs') plan
        if ($LASTEXITCODE -ne 0) { throw 'PLAN_CHANGED: state changed before mutation; review a new plan.' }
    } finally { $OutputEncoding = $previousOutputEncoding }
}
$summary = [ordered]@{}
$providerFailures = @()
$changesApplied = $false
$skillActions = @{}
$skillDefinitions = @(
    @{ Id = 'afyx-efficient-coding'; Name = 'Afyx Efficient Coding'; Source = $bundledEfficientCoding; Target = $efficientTarget },
    @{ Id = 'afyx-odoo-engineering'; Name = 'Afyx Odoo Engineering'; Source = $bundledOdooEngineering; Target = $odooTarget },
    @{ Id = 'afyx-engineering-expert'; Name = 'Afyx Engineering Expert'; Source = $bundledEngineeringExpert; Target = $expertTarget },
    @{ Id = 'afyx-ui-architect'; Name = 'Afyx UI Architect'; Source = $bundledUiArchitect; Target = $uiArchitectTarget }
)
# Prevalidate selected runtime companions before skill, runtime, or MCP mutation.
# A foreign or modified provider skill must block the plan, not cause a partial
# install followed by an ownership conflict late in the transaction.
if (-not $SkipProviderConfiguration -and $Provider.Count) {
    $requestedCompanions = @()
    foreach ($id in @('afyx-context', 'afyx-forge')) {
        $selected = if ($controlPlan) { $id -in $controlPlan.DesiredComponents }
            else { $componentActions.ContainsKey($id) -and $componentActions[$id] -ne 'skip' }
        if ($selected -and ($id -ne 'afyx-context' -or $env:AFYX_CONTEXT_OPT_IN -ne '0')) {
            $requestedCompanions += $id
        }
    }
    foreach ($id in $requestedCompanions) {
        foreach ($root in @($providerSkillRoots | Select-Object -Unique)) {
            $candidate = Join-Path $root $id
            $ownership = Get-AfyxSkillOwnership -Target $candidate -Component $id -ExpectedOwner 'afyx'
            if ($ownership -notin @('NOT_INSTALLED', 'AFYX_OWNED_UNMODIFIED', 'AFYX_OWNED_MODIFIED')) {
                throw "Provider companion preflight blocked before mutation: $candidate ($ownership)."
            }
        }
    }
}
if (-not $WhatIfPreference) {
    $adoptExcludes = @{}
    foreach ($k in $componentActions.Keys) {
        if ($componentActions[$k] -eq 'adopt') {
            $adoptExcludes[$k] = $true
            $adoptExcludes["afyx-$k"] = $true
            $adoptExcludes[($k -replace '^afyx-', '')] = $true
        }
    }
    Migrate-AfyxLegacySkills -TargetRoots (@($SkillsRoot) + @($additionalSkillRoots) + @($providerSkillRoots)) `
        -BundledEfficientCoding $bundledEfficientCoding -BundledOdooEngineering $bundledOdooEngineering `
        -ExcludeComponents $adoptExcludes
}
foreach ($component in $skillDefinitions) {
    $skillActions[$component.Id] = if ($controlPlan) { [string]$actionDecisions[$component.Id] } else { Resolve-ComponentAction $component.Id $component.Name }
}
foreach ($additionalRoot in $additionalSkillRoots) {
    foreach ($component in $skillDefinitions) {
        $replicaDesired = if ($controlPlan) { $component.Id -in $controlPlan.DesiredComponents } else { $skillActions[$component.Id] -notin @('skip', 'adopt') }
        if (-not $replicaDesired) { continue }
        $target = Join-Path $additionalRoot $component.Id
        $ownership = Get-AfyxSkillOwnership -Target $target -Component $component.Id -ExpectedOwner 'afyx'
        if ($ownership -notin @('NOT_INSTALLED', 'AFYX_OWNED_UNMODIFIED', 'AFYX_OWNED_MODIFIED')) {
            throw "Provider skill plan is blocked at $target because ownership is $ownership."
        }
    }
}
foreach ($component in $skillDefinitions) {
    $action = $skillActions[$component.Id]
    if ($action -eq 'skip') { $summary[$component.Name] = 'skipped'; continue }
    Write-AfyxStatus -Status INFO -Name $component.Name -Detail "$action in progress" -Terminal $terminal
    if ($action -eq 'adopt') {
        $targetPath = $component.Target
        if (-not (Test-Path -LiteralPath $targetPath)) {
            $legacyName = $component.Id -replace '^afyx-', ''
            $legacyPath = Join-Path (Split-Path -Parent $targetPath) $legacyName
            if (Test-Path -LiteralPath $legacyPath) { $targetPath = $legacyPath }
        }
        $summary[$component.Name] = Adopt-LegacySkillSafely $component.Id $component.Name $targetPath
    }
    else { $summary[$component.Name] = Install-ManagedSkillSafely $component.Id $component.Name $component.Source $component.Target ($action -in @('update', 'repair', 'downgrade')) }
    if (-not $WhatIfPreference) { $changesApplied = $true }
}
foreach ($additionalRoot in $additionalSkillRoots) {
    foreach ($component in $skillDefinitions) {
        $action = $skillActions[$component.Id]
        $replicaDesired = if ($controlPlan) { $component.Id -in $controlPlan.DesiredComponents } else { $action -notin @('skip', 'adopt') }
        if (-not $replicaDesired) { continue }
        $target = Join-Path $additionalRoot $component.Id
        $ownership = Get-AfyxSkillOwnership -Target $target -Component $component.Id -ExpectedOwner 'afyx'
        if ($ownership -notin @('NOT_INSTALLED', 'AFYX_OWNED_UNMODIFIED', 'AFYX_OWNED_MODIFIED')) {
            throw "Refusing to replace $($component.Name) at provider skill root $additionalRoot because ownership is $ownership."
        }
        $replicate = Install-ManagedSkillSafely $component.Id $component.Name $component.Source $target ($ownership -ne 'NOT_INSTALLED') $additionalRoot ($ownership -eq 'AFYX_OWNED_MODIFIED')
        $summary["$($component.Name) [$additionalRoot]"] = $replicate
        if (-not $WhatIfPreference) { $changesApplied = $true }
    }
}

if ($graphAction -eq 'skip') { $summary['Afyx Graph'] = 'skipped' }
else {
    Write-AfyxStatus -Status INFO -Name 'Afyx Graph' -Detail "$graphAction in progress" -Terminal $terminal
    $arguments = if ($graphState -eq 'NOT INSTALLED') { @{} } elseif ($graphAction -eq 'update') { @{ Update = $true } } else { @{ Replace = $true } }
    $arguments.RuntimeRoot = $graphRuntimeRoot
    if ($Offline) { $arguments.Offline = $true }
    if ($NoBuildFallback) { $arguments.NoBuildFallback = $true }
    if ($AllowDirtySource) { $arguments.AllowDirtySource = $true }
    if ($SkipGraphPathUpdate) { $arguments.SkipPathUpdate = $true }
    # ProviderAdapter/v1 owns one transactional MCP configuration pass for every selected provider.
    $arguments.SkipMcp = $true
    if (-not (Invoke-AfyxInstallStage -Stage 'Afyx Graph' -Description "$graphAction local build / package verification" -Action { & $graphInstaller -Confirm:$false -WhatIf:$WhatIfPreference @arguments })) { throw 'Afyx Graph installation failed.' }
    $summary['Afyx Graph'] = $graphAction
    if (-not $WhatIfPreference) { $changesApplied = $true }
}

if ($providerMcpRequested) {
    $installedEntry = Join-Path $graphRuntimeRoot 'current\lib\dist\bin\afyx-graph.js'
    $providerArguments = Get-AfyxProviderArguments $installedEntry
    if (-not $WhatIfPreference) { $providerArguments += '--apply' }
    if ($WhatIfPreference) { Write-Host "WhatIf: would configure selected provider MCP entries through ProviderAdapter/v1" }
    elseif (Test-Path -LiteralPath $installedEntry -PathType Leaf) {
        $providerJson = (& $nodeCommand.Source @providerArguments) -join ''
        $providerExit = $LASTEXITCODE
        $providerResult = try { $providerJson | ConvertFrom-AfyxJson -Depth 20 } catch { $null }
        Write-Host "Provider transaction: $(if ($providerResult) { $providerResult.status } else { 'UNREADABLE' })"
        $providerDiagnostics = @(Format-AfyxProviderDiagnostics -Stage 'Graph MCP' -Result $providerResult -ExitCode $providerExit -Raw $providerJson)
        foreach ($line in $providerDiagnostics) { Write-Host $line }
        if ($providerExit -ne 0 -or -not $providerResult -or $providerResult.status -eq 'BLOCKED') {
            $providerFailures += "Graph MCP ($(if ($providerResult) { $providerResult.status } else { 'UNREADABLE' }); $($providerDiagnostics.Count) provider diagnostic(s) above)"
        }
        $providerEntries = if ($providerResult -and $providerResult.PSObject.Properties['providers']) { @($providerResult.providers) } else { @() }
        foreach ($providerEntry in $providerEntries) { $summary["$($providerEntry.provider) MCP"] = $providerEntry.status }
        foreach ($actionEntry in @($providerEntries | Where-Object { $_.status -eq 'CONFIGURED_ACTION_REQUIRED' })) {
            Write-Warning "$($actionEntry.provider) MCP needs a follow-up action ($($actionEntry.reason)): $($actionEntry.detail)"
        }
        if (@($providerEntries | Where-Object { $_.changed }).Count) { $changesApplied = $true }
    } else { throw 'Installed Graph entry is unavailable for selected provider configuration.' }
}

$shouldInstallHostBridge = (-not $SkipProviderConfiguration) -and (
    $changesApplied -or
    (@($actionDecisions.Values | Where-Object { $_ -notin @('skip', 'blocked') }).Count -gt 0) -or
    ($controlPlan -and $controlPlan.DesiredComponents.Count -gt 0)
)
if ($shouldInstallHostBridge) {
    $hostBridgeInstalledEntry = Join-Path $HostBridgeRuntimeRoot 'current\afyx-host-bridge.mjs'
    if ($WhatIfPreference) {
        Write-Host "WhatIf: would install AfyxHostBridge/v1 at $HostBridgeRuntimeRoot"
    } else {
        $bridgeJson = (& $nodeCommand.Source $hostBridgeLifecycle '--install' '--source-root' (Join-Path $packageRoot 'scripts') `
            '--runtime-root' $HostBridgeRuntimeRoot '--source-revision' $sourceCommit) -join ''
        if ($LASTEXITCODE -ne 0) { throw "Host bridge installation failed: $bridgeJson" }
        $bridgeResult = $bridgeJson | ConvertFrom-AfyxJson -Depth 10
        if ($bridgeResult.status -ne 'READY') { throw "Host bridge verification failed: $bridgeJson" }
        # An unchanged bridge was still installed and integrity-verified READY: it is current, not skipped.
        $summary['Afyx Universal Host Bridge'] = if ($bridgeResult.changed) { 'installed' } else { 'current' }
        if ($bridgeResult.changed) { $changesApplied = $true }
    }
    $workflowProviders = @($Provider | Where-Object {
        ($_ -eq 'antigravity' -and $ProviderScope -eq 'global') -or
        ($_ -in @('claude', 'claude-desktop')) -or
        ($_ -eq 'codex' -and $ProviderScope -eq 'global')
    })
    if (-not $SkipProviderConfiguration -and -not $SkipGraphMcp -and $workflowProviders.Count -and (Test-Path -LiteralPath $hostBridgeInstalledEntry -PathType Leaf)) {
        $wfArguments = Get-AfyxWorkflowProviderArguments $hostBridgeInstalledEntry $workflowProviders
        if (-not $WhatIfPreference) { $wfArguments += '--apply' }
        if ($WhatIfPreference) { Write-Host "WhatIf: would configure host bridge MCP entries through ProviderAdapter/v1" }
        else {
            $wfJson = (& $nodeCommand.Source @wfArguments) -join ''
            $wfExit = $LASTEXITCODE
            $wfResult = try { $wfJson | ConvertFrom-AfyxJson -Depth 20 } catch { $null }
            $wfDiagnostics = @(Format-AfyxProviderDiagnostics -Stage 'Workflow MCP' -Result $wfResult -ExitCode $wfExit -Raw $wfJson)
            foreach ($line in $wfDiagnostics) { Write-Host $line }
            if ($wfExit -ne 0 -or -not $wfResult -or $wfResult.status -eq 'BLOCKED') {
                $providerFailures += "Workflow MCP ($(if ($wfResult) { $wfResult.status } else { 'UNREADABLE' }); $($wfDiagnostics.Count) provider diagnostic(s) above)"
            }
            $wfEntries = if ($wfResult -and $wfResult.PSObject.Properties['providers']) { @($wfResult.providers) } else { @() }
            foreach ($wfEntry in $wfEntries) { $summary["$($wfEntry.provider) workflow MCP"] = $wfEntry.status }
            if (@($wfEntries | Where-Object { $_.changed }).Count) { $changesApplied = $true }
        }
    }
}

$contextState = $states['Afyx Context Engine']
if ($contextAction -eq 'skip') { $summary['Afyx Context Engine'] = 'skipped' }
else {
    Write-AfyxStatus -Status INFO -Name 'Afyx Context Engine' -Detail "$contextAction in progress; task-based enablement available; Graph consumer registration still requires integration support" -Terminal $terminal
    $contextArguments = @{ RuntimeRoot = $ContextRuntimeRoot }
    if ($contextAction -eq 'update') { $contextArguments.Update = $true }
    elseif ($contextAction -in @('repair', 'downgrade')) { $contextArguments.Repair = $true }
    if (-not (Invoke-AfyxInstallStage -Stage 'Afyx Context Engine' -Description "$contextAction runtime" -Action { & $contextInstaller -Confirm:$false -WhatIf:$WhatIfPreference @contextArguments })) { throw 'Afyx Context installation failed.' }
    $summary['Afyx Context Engine'] = $contextAction
    if (-not $WhatIfPreference) { $changesApplied = $true }
}

# Provider integration of the selected ACE runtime is a separate, Afyx-owned
# skill companion. It does not change Graph MCP responses or external provider
# toggles. Native Context CLI remains independently usable without this skill.
$contextCompanionDesired = -not $SkipProviderConfiguration -and $env:AFYX_CONTEXT_OPT_IN -ne '0' -and (
    $(if ($controlPlan) { 'afyx-context' -in $controlPlan.DesiredComponents }
      else { $contextAction -ne 'skip' })
)
$contextReadyForCompanion = $contextAction -ne 'skip' -or $contextState -eq 'HEALTHY'
if ($contextCompanionDesired -and $contextReadyForCompanion -and $Provider.Count) {
    if (-not (Test-SkillManifest $contextCompanionSource)) { throw 'Bundled Afyx Context provider companion is invalid.' }
    foreach ($root in @($providerSkillRoots | Select-Object -Unique)) {
        $target = Join-Path $root 'afyx-context'
        $ownership = Get-AfyxSkillOwnership -Target $target -Component 'afyx-context' -ExpectedOwner 'afyx'
        if ($ownership -notin @('NOT_INSTALLED', 'AFYX_OWNED_UNMODIFIED', 'AFYX_OWNED_MODIFIED')) {
            throw "Refusing automatic Context companion replacement at $target because ownership is $ownership."
        }
        $replace = ($ownership -ne 'NOT_INSTALLED') -and ($contextAction -ne 'skip' -or $ownership -eq 'AFYX_OWNED_MODIFIED' -or $Force -or $UpdateInstalled)
        $summary["Afyx Context Companion [$root]"] = Install-ManagedSkillSafely 'afyx-context' 'Afyx Context Companion' $contextCompanionSource $target $replace $root ($ownership -eq 'AFYX_OWNED_MODIFIED')
        if (-not $WhatIfPreference -and $replace) { $changesApplied = $true }
    }
}

$forgeState = $states['Afyx Forge Core']
if ($forgeAction -eq 'skip') { $summary['Afyx Forge Core'] = 'skipped' }
else {
    Write-AfyxStatus -Status INFO -Name 'Afyx Forge Core' -Detail "$forgeAction in progress; assistive guidance only" -Terminal $terminal
    $forgeArguments = @{ RuntimeRoot = $ForgeRuntimeRoot }
    if ($forgeAction -eq 'update') { $forgeArguments.Update = $true }
    elseif ($forgeAction -in @('repair', 'downgrade')) { $forgeArguments.Repair = $true }
    if (-not (Invoke-AfyxInstallStage -Stage 'Afyx Forge Core' -Description "$forgeAction runtime" -Action { & $forgeInstaller -Confirm:$false -WhatIf:$WhatIfPreference @forgeArguments })) { throw 'Afyx Forge Core installation failed.' }
    $summary['Afyx Forge Core'] = $forgeAction
    if (-not $WhatIfPreference) { $changesApplied = $true }
}
# The selected Forge Core contributes a skill surface, not autonomous runtime
# execution. Formal A8 acceptance remains gated.
$forgeCompanionDesired = -not $SkipProviderConfiguration -and (
    $(if ($controlPlan) { 'afyx-forge' -in $controlPlan.DesiredComponents }
      else { $forgeAction -ne 'skip' })
)
$forgeReadyForCompanion = $forgeAction -ne 'skip' -or $states['Afyx Forge Core'] -eq 'HEALTHY'
if ($forgeCompanionDesired -and $forgeReadyForCompanion -and $Provider.Count) {
    if (-not (Test-SkillManifest $forgeCompanionSource)) { throw 'Bundled Afyx Forge provider companion is invalid.' }
    foreach ($root in @($providerSkillRoots | Select-Object -Unique)) {
        $target = Join-Path $root 'afyx-forge'
        $ownership = Get-AfyxSkillOwnership -Target $target -Component 'afyx-forge' -ExpectedOwner 'afyx'
        if ($ownership -notin @('NOT_INSTALLED', 'AFYX_OWNED_UNMODIFIED', 'AFYX_OWNED_MODIFIED')) {
            throw "Refusing automatic Forge companion replacement at $target because ownership is $ownership."
        }
        $summary["Afyx Forge Companion [$root]"] = Install-ManagedSkillSafely 'afyx-forge' 'Afyx Forge Companion' $forgeCompanionSource $target ($ownership -ne 'NOT_INSTALLED') $root ($ownership -eq 'AFYX_OWNED_MODIFIED')
        if (-not $WhatIfPreference) { $changesApplied = $true }
    }
}

# Earlier versions also copied the skills into Codex's own folder. Unchanged copies go to the backups; changed ones stay and are named.
if ($codexDuplicateRoot -and -not $WhatIfPreference) {
    foreach ($id in @($skillDefinitions.Id) + @('afyx-context', 'afyx-forge')) {
        $copy = Join-Path $codexDuplicateRoot $id
        if (-not (Test-Path -LiteralPath $copy) -or -not (Test-Path -LiteralPath (Join-Path $SkillsRoot $id))) { continue }
        try { Remove-AfyxSkillSafely -SkillsRoot $codexDuplicateRoot -Component $id -Target $copy -ExpectedOwner 'afyx' -Confirm:$false; $changesApplied = $true }
        catch { Write-Warning "Codex cannot run `$$id while $copy also exists. $($_.Exception.Message)" }
    }
}

$usageAction = if ($controlPlan) {
    if ($actionDecisions.Contains('afyx-usage-intelligence')) { [string]$actionDecisions['afyx-usage-intelligence'] } else { [string]$actionDecisions['codex-usage-tracking'] }
} else { Resolve-ComponentAction 'afyx-usage-intelligence' 'Usage Tracking' }
if (-not $usageAction) { $usageAction = 'skip' }
if (-not $SkipProviderConfiguration -and -not $WhatIfPreference) {
    if ('claude' -in $Provider -and $ProviderScope -eq 'global') {
        if (-not $nodeCommand) { throw 'Node.js is required to configure Claude Code instructions.' }
        & $nodeCommand.Source (Join-Path $packageRoot 'scripts\afyx-global-routing.mjs') --providers claude --claude-home $ClaudeHome --apply
        if ($LASTEXITCODE -ne 0) { throw 'Claude Code instruction block was not applied.' }
    }
    if ('claude-desktop' -in $Provider) {
        if (-not $nodeCommand) { throw 'Node.js is required to prepare Claude Desktop skill archives.' }
        $archiveIds = @()
        foreach ($component in (Get-AfyxComponentContract | Where-Object { $_.type -eq 'skill' })) {
            $id = [string]$component.id
            if (($controlPlan -and $id -in $controlPlan.DesiredComponents) -or
                (-not $controlPlan -and $skillActions[$id] -notin @('skip', 'adopt'))) { $archiveIds += $id }
        }
        if ($archiveIds.Count) {
            & $nodeCommand.Source (Join-Path $packageRoot 'scripts\afyx-desktop-skills.mjs') apply $AfyxInstallRoot @archiveIds
            if ($LASTEXITCODE -ne 0) { throw 'Claude Desktop skill archive preparation failed.' }
        }
    }
}

if ($usageAction -eq 'skip') { $summary['Usage Tracking'] = 'skipped'; Write-Host 'Usage Tracking: skipped' }
else {
    Write-AfyxStatus -Status INFO -Name 'Usage Tracking' -Detail "$usageAction in progress" -Terminal $terminal
    if (-not (Invoke-AfyxInstallStage -Stage 'Usage Tracking' -Description "$usageAction tracking hooks" -Action { & $usageTrackerInstaller -CodexHome $codexHome -Confirm:$false -WhatIf:$WhatIfPreference })) { throw 'Codex Usage Tracking installation failed.' }
    $summary['Usage Tracking'] = $usageAction
    if (-not $WhatIfPreference) { $changesApplied = $true }
}

if ($providerFailures.Count) { throw "Provider configuration incomplete: $($providerFailures -join ', ')." }
$receipt = @()
foreach ($entry in $summary.GetEnumerator()) {
    # Provider projections ("<Name> [<skills root>]") and companions inherit their component's state.
    $componentId = Get-AfyxSummaryComponentId -Name ([string]$entry.Key)
    $cObj = if ($componentId -and $componentStates.ContainsKey($componentId)) { $componentStates[$componentId] } else { $null }
    $componentState = if ($cObj) { [string]$cObj.State } else { '' }
    $receipt += [pscustomobject]@{
        Status = Get-AfyxOutcomeStatus -ComponentState $componentState -Action ([string]$entry.Value) -WhatIf:$WhatIfPreference
        Name = [string]$entry.Key
        Detail = "outcome=$($entry.Value)"
    }
}
# Expose 8 Universal Native Capability Summaries (v1.2.0)
if ($states['Afyx Context Engine'] -eq 'HEALTHY' -or ($contextAction -and $contextAction -ne 'skip')) {
    $receipt += [pscustomobject]@{ Status = 'NOT PROBED'; Name = 'Capability: afyx-work-ledger'; Detail = 'Cryptographic task ledger and verified execution receipts' }
    $receipt += [pscustomobject]@{ Status = 'NOT PROBED'; Name = 'Capability: afyx-impact-simulator'; Detail = 'Deterministic change blast radius and ripple simulation' }
    $receipt += [pscustomobject]@{ Status = 'NOT PROBED'; Name = 'Capability: afyx-db-inspector'; Detail = 'Read-only contained SQLite schema and data inspection' }
    $receipt += [pscustomobject]@{ Status = 'NOT PROBED'; Name = 'Capability: afyx-env-preflight'; Detail = 'Host and workspace environment prerequisite preflight' }
    $receipt += [pscustomobject]@{ Status = 'NOT PROBED'; Name = 'Capability: afyx-cli-compactor'; Detail = 'Lossless CLI output compaction with recoverable spills' }
    $receipt += [pscustomobject]@{ Status = 'NOT PROBED'; Name = 'Capability: afyx-massive-context'; Detail = 'Bounded streaming navigation and slice extraction' }
}
if ($states['Afyx Forge Core'] -eq 'HEALTHY' -or ($forgeAction -and $forgeAction -ne 'skip')) {
    $receipt += [pscustomobject]@{ Status = 'NOT PROBED'; Name = 'Capability: afyx-migration-planner'; Detail = 'Schema and system migration planning, rollback design' }
    $receipt += [pscustomobject]@{ Status = 'NOT PROBED'; Name = 'Capability: afyx-api-contract-validator'; Detail = 'Cross-spec API contract validator (OpenAPI, GraphQL, Protobuf)' }
}
if ($wizardMode) { Show-AfyxStep -Current 5 -Terminal $terminal }
Show-AfyxReceipt -Items $receipt -Terminal $terminal
if (-not $WhatIfPreference -and -not $ValidateOnly -and $AfyxInstallRoot -and (!$UpdateInstalled -or $Preset)) {
    $receiptTmp = $null
    try {
        if (-not (Test-Path -LiteralPath $AfyxInstallRoot)) { New-Item -ItemType Directory -Path $AfyxInstallRoot -Force | Out-Null }
        $desiredForReceipt = if ($controlPlan) { [string[]]@($controlPlan.DesiredComponents) } else { $null }
        $receiptItems = foreach ($row in $receipt) {
            if ([string]$row.Name -like 'Capability:*') { continue }
            ConvertTo-AfyxReceiptComponent -Name ([string]$row.Name) -Status ([string]$row.Status) -Detail ([string]$row.Detail) -DesiredComponents $desiredForReceipt
        }
        $durableReceipt = [ordered]@{
        providerScope = $ProviderScope
        installBinding = (& node (Join-Path $packageRoot 'scripts/afyx-update-preferences.mjs') binding $AfyxInstallRoot $WorkspaceRoot $ProviderScope)
        skipProviderConfiguration = [bool]$SkipProviderConfiguration
        skipGraphMcp = [bool]$SkipGraphMcp
        portableWorkspace = [bool]$PortableWorkspace
        skipGraphPathUpdate = [bool]$SkipGraphPathUpdate
            schema = 1
            contract = 'AfyxInstallReceipt/v1'
            owner = 'afyx'
            kitVersion = [string]$kitPkgVersion
            preset = [string]$Preset
            # The unary comma keeps a one-element selection a JSON array.
            effectiveComponents = if ($controlPlan) { , [string[]]@($controlPlan.DesiredComponents) } else { $null }
            customComponents = @($CustomComponent)
            providers = @($Provider)
            issuedAt = (Get-Date).ToUniversalTime().ToString('o')
            components = @($receiptItems)
        }
        $receiptPath = Join-Path $AfyxInstallRoot 'install-receipt.json'
        # Move-Item onto an existing directory would silently move the file inside it.
        if (Test-Path -LiteralPath $receiptPath -PathType Container) { throw "receipt path is a directory: $receiptPath" }
        $receiptTmp = "$receiptPath.tmp.$PID"
        $durableReceipt | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath $receiptTmp -Encoding utf8
        Move-Item -LiteralPath $receiptTmp -Destination $receiptPath -Force
    } catch {
        # Never fail an already-completed installation, but never hide a missing receipt either.
        Write-Warning "Durable install receipt was not written to ${AfyxInstallRoot}: $($_.Exception.Message)"
        if ($receiptTmp -and (Test-Path -LiteralPath $receiptTmp)) { Remove-Item -LiteralPath $receiptTmp -Force -ErrorAction SilentlyContinue }
    }
}
if ($wizardMode) {
    Write-AfyxText -Terminal $terminal -Tone Muted -Text "Verify: run '$packageRoot\verify.ps1' with preset $Preset and the same provider, scope, workspace, and runtime roots."
    Write-AfyxText -Terminal $terminal -Tone Muted -Text "Recovery: rerun this installer to repair AFYX-owned drift, or review & '$packageRoot\uninstall.ps1' -WhatIf before removal."
}
if ($WhatIfPreference) { Write-AfyxStatus -Status PLANNED -Name 'WhatIf complete' -Detail 'no files or configuration were changed' -Terminal $terminal }
elseif ($changesApplied) { Write-AfyxStatus -Status 'RESTART REQUIRED' -Name 'Provider session' -Detail 'start a new provider session to load installed components' -Terminal $terminal }
else { Write-AfyxStatus -Status 'NO CHANGE' -Name 'Installation' -Detail 'existing healthy components were preserved' -Terminal $terminal }
} catch {
    if (Test-AfyxDashboard -Terminal $terminal) {
        Write-AfyxStatus -Status FAILED -Name 'Installation stopped' -Detail $_.Exception.Message -Terminal $terminal
    }
    # Each component is replaced or restored as a whole; the ones before the failure stay installed, so name them and the way on.
    $finished = @(if ($summary -and -not $WhatIfPreference) {
        $summary.GetEnumerator() | Where-Object { $_.Value -notin @('skipped', 'current', 'BLOCKED', 'INCOMPATIBLE') } | ForEach-Object { $_.Key }
    })
    if ($finished.Count) {
        Write-AfyxStatus -Status WARNING -Name 'Installation is incomplete' -Detail "finished before the failure and kept: $($finished -join ', '). Fix the cause, then run the same command again; it continues with the rest. If you chose single components, leave out the finished ones. 'verify' shows the current state." -Terminal $terminal
    }
    throw
} finally {
    Disable-AfyxDashboard -Terminal $terminal
}
