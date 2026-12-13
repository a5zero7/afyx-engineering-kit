[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$SkillsRoot = (Join-Path $(if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }) '.agents\skills'),
    [switch]$SkipSelfUpdate,

    [string[]]$ComponentAction = @(),
    [string]$Preset = '',
    [string[]]$CustomComponent = @(),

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
    [string]$GeminiHome = $(if ($env:AFYX_GEMINI_HOME) { $env:AFYX_GEMINI_HOME } else { Join-Path $(if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }) '.gemini' }),
    [string]$ClaudeHome = $(if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { Join-Path $(if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }) '.claude' }),
    [string]$ClaudeConfigDir = $(if ($env:CLAUDE_CONFIG_DIR) { $env:CLAUDE_CONFIG_DIR } else { '' }),
    [switch]$SkipProviderConfiguration,
    [string]$ContextRuntimeRoot = $(if ($env:AFYX_CONTEXT_RUNTIME_ROOT) { $env:AFYX_CONTEXT_RUNTIME_ROOT } else { Join-Path $(if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }) '.afyx\context' }),
    [string]$ForgeRuntimeRoot = $(if ($env:AFYX_FORGE_RUNTIME_ROOT) { $env:AFYX_FORGE_RUNTIME_ROOT } else { Join-Path $(if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }) '.afyx\forge' }),
    [string]$AfyxInstallRoot = $(if ($env:AFYX_INSTALL_ROOT) { $env:AFYX_INSTALL_ROOT } else { Join-Path $(if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }) '.afyx' }),
    [string]$HostBridgeRuntimeRoot = $(if ($env:AFYX_HOST_BRIDGE_RUNTIME_ROOT) { $env:AFYX_HOST_BRIDGE_RUNTIME_ROOT } else { Join-Path $(if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }) '.afyx\host-bridge' })
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$kitPkgVersion = (Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'package.json') -Encoding utf8 | ConvertFrom-Json).version
Write-Host "Afyx Engineering Kit v$kitPkgVersion — Windows updater (PowerShell)"
$installer = Join-Path $PSScriptRoot 'install.ps1'
$root = $PSScriptRoot
if (-not $PSBoundParameters.ContainsKey('SkillsRoot') -and $ProviderScope -eq 'workspace' -and 'antigravity' -in $Provider) {
    $SkillsRoot = Join-Path $WorkspaceRoot '.agents\skills'
}

if ($InstallUsageTracker -and $SkipUsageTracker) {
    Write-Error '-InstallUsageTracker and -SkipUsageTracker cannot be used together.'
    exit 1
}

foreach ($id in $CustomComponent) {
    if ($id -in @('prompt-master', 'headroom')) {
        throw "Component '$id' is retired from Afyx Kit and remains externally/user managed; no changes were made."
    }
}
foreach ($specification in $ComponentAction) {
    if ($specification -match '^([a-z0-9-]+)=' -and $Matches[1] -in @('prompt-master', 'headroom')) {
        throw "Component '$($Matches[1])' is retired from Afyx Kit and remains externally/user managed; no changes were made."
    }
}

Write-Host 'Afyx Engineering Kit — Windows updater (PowerShell)'

if ($Offline -and -not $SkipSelfUpdate) {
    Write-Host 'Offline mode: self-update skipped; using the current local source intentionally.'
} elseif (-not $SkipSelfUpdate) {
    $git = Get-Command git -ErrorAction SilentlyContinue
  if (-not $git -and (Test-Path -LiteralPath (Join-Path $root '.git'))) {
        Write-Error 'Git executable not found. Self-update cannot be performed. Re-run with -SkipSelfUpdate only if using the current checkout intentionally.'
        exit 1
    }
  if (Test-Path -LiteralPath (Join-Path $root '.git')) { & git -C $root rev-parse --is-inside-work-tree *> $null }
  if (-not (Test-Path -LiteralPath (Join-Path $root '.git')) -or $LASTEXITCODE -ne 0) {
        Write-Warning 'Self-update unavailable: source directory is not a Git repository. Continuing with current source.'
    } else {
        $status = & git -C $root status --porcelain
        if ($LASTEXITCODE -ne 0) { Write-Error 'Unable to inspect Git worktree status; updater aborted.'; exit 1 }
        if ($status) {
            Write-Error 'Local changes detected. Self-update and installation aborted. Run git status to handle local changes, or intentionally use .\update.ps1 -SkipSelfUpdate.'
            exit 1
        }
        if ($WhatIfPreference) {
            Write-Host 'WhatIf: skipping git pull --ff-only; repository will not be modified.'
    } else {
      $branch = & git -C $root symbolic-ref --quiet --short HEAD
      $upstream = if ($LASTEXITCODE -eq 0 -and $branch) { & git -C $root for-each-ref '--format=%(upstream)' "refs/heads/$branch" }
      if (-not $upstream) {
        Write-Host 'No upstream branch configured; self-update skipped. Continuing current source.'
      } else {
        & git -C $root pull --ff-only
        if ($LASTEXITCODE -ne 0) { Write-Error 'Self-update failed; installer was not run.'; exit 1 }
      }
    }
    }
} else { Write-Host 'Self-update skipped by -SkipSelfUpdate; using current local source intentionally.' }

$usageArguments = @{}
foreach ($option in @('SkillsRoot','ProviderScope')) {
    if ($PSBoundParameters.ContainsKey($option)) { $usageArguments[$option] = $PSBoundParameters[$option] }
}
if ($InstallUsageTracker) { $usageArguments.InstallUsageTracker = $true }
elseif ($SkipUsageTracker) { $usageArguments.SkipUsageTracker = $true }

& $installer -UpdateInstalled -ComponentAction $ComponentAction -Preset $Preset -CustomComponent $CustomComponent -Offline:$Offline -NoBuildFallback:$NoBuildFallback -AllowDirtySource:$AllowDirtySource -AllowDowngrade:$AllowDowngrade -SkipGraphMcp:$SkipGraphMcp -SkipGraphPathUpdate:$SkipGraphPathUpdate -PortableWorkspace:$PortableWorkspace -Provider $Provider -WorkspaceRoot $WorkspaceRoot -GeminiHome $GeminiHome -ClaudeHome $ClaudeHome -ClaudeConfigDir $ClaudeConfigDir -SkipProviderConfiguration:$SkipProviderConfiguration -ContextRuntimeRoot $ContextRuntimeRoot -ForgeRuntimeRoot $ForgeRuntimeRoot -AfyxInstallRoot $AfyxInstallRoot -HostBridgeRuntimeRoot $HostBridgeRuntimeRoot -Confirm:$false -WhatIf:$WhatIfPreference @usageArguments
$installerSucceeded = $?
$installerExitCode = 0
if (Test-Path -LiteralPath variable:LASTEXITCODE) { $installerExitCode = [int]$LASTEXITCODE }
if (-not $installerSucceeded -and $installerExitCode -eq 0) { $installerExitCode = 1 }
if ($installerExitCode -ne 0) { exit $installerExitCode }
exit 0
