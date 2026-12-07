[CmdletBinding(SupportsShouldProcess)]
param(
    [string]$CodexHome = $(if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $env:USERPROFILE '.codex' }),
    [string]$StateDir = $(if ($env:AFYX_USAGE_STATE_DIR) { $env:AFYX_USAGE_STATE_DIR } else { '' }),
    [string]$VSCodeUserTasksPath = (Join-Path $env:APPDATA 'Code\User\tasks.json'),
    [string]$HooksPath,
    [switch]$SkipVSCodeTask,
    [switch]$Uninstall
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$legacyInstaller = Join-Path $PSScriptRoot 'install-codex-usage-tracker.ps1'
if (-not (Test-Path -LiteralPath $legacyInstaller -PathType Leaf)) {
    throw "Required provider lifecycle backend missing: $legacyInstaller"
}

$forward = @{
    CodexHome           = $CodexHome
    VSCodeUserTasksPath = $VSCodeUserTasksPath
    SkipVSCodeTask      = [bool]$SkipVSCodeTask
    Uninstall           = [bool]$Uninstall
}
if ($HooksPath) { $forward.HooksPath = $HooksPath }
if ($WhatIfPreference) { $forward.WhatIf = $true }
if ($ConfirmPreference -eq 'None') { $forward.Confirm = $false }

& $legacyInstaller @forward

if (-not $Uninstall -and -not $WhatIfPreference) {
    $effectiveStateDir = if ($StateDir) { $StateDir } else { Join-Path $CodexHome 'tools' }
    $legacyLatest = Join-Path $CodexHome 'tools\codex-usage-latest.json'
    $neutralLatest = Join-Path $effectiveStateDir 'afyx-usage-latest.json'
    if ((Test-Path -LiteralPath $legacyLatest -PathType Leaf) -and -not (Test-Path -LiteralPath $neutralLatest -PathType Leaf)) {
        [IO.Directory]::CreateDirectory($effectiveStateDir) | Out-Null
        $staged = "$neutralLatest.afyx-migrate-$([guid]::NewGuid().ToString('N'))"
        try {
            Copy-Item -LiteralPath $legacyLatest -Destination $staged
            Move-Item -LiteralPath $staged -Destination $neutralLatest -Force
        } finally {
            if (Test-Path -LiteralPath $staged) { Remove-Item -LiteralPath $staged -Force }
        }
    }
}