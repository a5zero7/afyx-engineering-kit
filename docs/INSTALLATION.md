# Installation and Lifecycle Guide

For a short guided path, use [First use](GETTING_STARTED.md). This is the full
reference for Windows x64, Linux x64, macOS ARM64, and macOS Intel, whose Graph
archives are part of the npm package and are exercised in CI. macOS has had no
external pilot. Other architectures have no bundled Graph archive. Preview first:
installation changes only selected Afyx-owned destinations, but those changes are
real.

## Install AFYX Engineering Kit — Windows & WSL2

### Public npm package

Requires Node.js 22.13 or newer (23.4 or newer in the 23 line). The installer refuses an older version
before it changes anything. Without Graph, 22.5 is enough. Pin the version you intend to install:

```bash
npx afyx-engineering-kit@2.0.0 install
```

### Upgrade from 1.8

`update` refuses an installation made by 1.8.0 or earlier. Its receipt records
neither the scope nor the configuration you turned off, and guessing could switch
something back on. The message contains the exact `install` command. Run it once,
with any `--provider-scope workspace` or `--skip-...` option you used before;
`update` works from then on.

What else changes:

| Area | Before | From 2.0.0 |
|---|---|---|
| Graph index | `.afyx-graph/` | `.afyx-graph-g2/`. Run `afyx-graph sync` once per project. The old index is left untouched |
| `AFYX_GRAPH_STATE_DIR` | Any earlier index was opened | An index from an earlier generation is refused; use a new directory |
| `afyx-graph sync` while another process holds the lock | Exit 0, "Already up to date" | Exit 1. Retry when the other process is done |
| `afyx-graph init` that fails | Could exit 0 | Exit 1; Ctrl-C gives 130 |
| `afyx_workflow` without a `task` object | Accepted | JSON-RPC error `-32602` |

To go back, run `npx afyx-engineering-kit@1.8.0 install` with the same options.
The old Graph index is still there.

### Interactive installation

An interactive ANSI terminal shows
**Detect → Select → Configure → Install → Finish**. Narrow terminals,
`NO_COLOR`, piped output, and CI use the text flow. Use `--ui plain` to request
text output or `--ui tui` to require a capable interactive terminal. Core skills
can be installed without a provider; an explicitly requested provider must be
available. Architectures without a Graph archive do not support presets that
include Graph. `--preset` and `--non-interactive` retain the
deterministic CLI path.

The interactive Review screen reads the platform backend plan, including current
state, action, target, ownership, version, and prerequisites. Changes to reviewed
program files or provider configuration require a fresh confirmation; the backend
also checks the plan immediately before mutation. Finish runs the backend verifier
and exposes component versions and individual checks in a navigable receipt.
Use Tab to focus long activity details, arrow keys to scroll, and Esc to close the
receipt. A failed required component or verification returns a nonzero exit code.

Installation of Context or Forge does not authorize autonomous execution and
respects explicit OFF. Check the registry version with
`npm view afyx-engineering-kit@latest version`.

### Local Developer Setup (Bare NPX Offline Resolution)

When operating locally without public npm registry access, link the repository into your user-level npm global environment:

Windows 11:
```powershell
.\scripts\link-global-dev.ps1 -Install
.\scripts\link-global-dev.ps1 -Verify
```

WSL2:
```bash
./scripts/link-global-dev.sh --install
./scripts/link-global-dev.sh --verify
```

After linking, bare `npx` resolves locally from any directory without downloading from `registry.npmjs.org`:

```bash
npx afyx-engineering-kit install --preset full --skip-provider-configuration
```

To unlink:
```powershell
.\scripts\link-global-dev.ps1 -Uninstall
```

### WSL2 and the platform wrapper

On WSL2, keep the isolated profile, npm cache, installed Graph runtime, and
Graph state on the Linux filesystem (for example under `/home`), even when
working with source under `/mnt/d`. An MB9 test profile entirely under `/mnt/d`
needed about 15.3 seconds for MCP initialization and exceeded the verifier's
15-second limit; the same package installed under the Linux filesystem passed
verification and initialized MCP in about 0.15 seconds. This Alpha does not
promise that WSL2 runtime profiles on Windows-mounted drives pass that limit.

The universal CLI package `afyx-engineering-kit` is a thin, zero-dependency Node.js wrapper that detects the host platform:
- On **Windows**: delegates transparently to native PowerShell (`install.ps1`, `verify.ps1`, `scripts/afyx-doctor.ps1`, `update.ps1`, `uninstall.ps1`) using `pwsh` (or `powershell.exe`).
- On **Linux & macOS**: delegates transparently to Bash (`install.sh`, `verify.sh`, `scripts/afyx-doctor.sh`, `update.sh`, `uninstall.sh`).

All canonical CLI commands (`install`, `verify`, `doctor`, `update`, `uninstall`) and options (`--preset`, `--provider`, `--provider-scope`, `--dry-run`, `--force`, `--offline`) are normalized across platforms.

### Packaged Component Asset Scope & Runtime Boundaries

The universal npm package bundles all eight registered components:
- **Skills**: `skills/afyx-efficient-coding`, `skills/afyx-odoo-engineering`, `skills/afyx-engineering-expert`, `skills/afyx-ui-architect` (fully bundled).
- **Engines**: `afyx-context` (Context Engine) and `afyx-forge` (Forge Core) (fully bundled Node.js runtimes).
- **Tools**: `tools/afyx-usage-intelligence` and provider adapters (fully bundled).

For **Afyx Graph** (`recommended` and `full`), the Windows, Linux, and macOS
release archives are included in the npm package. The installer validates archive integrity
and installs the matching runtime without building source. An explicit
`--graph-runtime-root` selects a different owned destination. `update` reuses
the packaged component assets without requiring a Git checkout.

## Requirements

| Requirement | When needed | Notes |
|---|---|---|
| Git | Always | Clone, source identity, and safe fast-forward update |
| Windows PowerShell 5.1+ or PowerShell 7 | Windows | Native Windows path; WSL is not required. Codex with `recommended` or `full` needs PowerShell 7, because the usage tracker does: run `.\install.ps1` in `pwsh`. The installer checks this before it changes anything |
| Bash 3.2+ | Linux/macOS | `install.sh`, `update.sh`, `verify.sh`, `uninstall.sh` |
| Codex CLI, Antigravity (`agy`), or Claude Code CLI | Skill/MCP host | Native Codex MCP configuration requires `codex.exe` or `codex.cmd` on Windows; the VS Code extension alone is not a CLI |
| Node.js 22.13+ | Graph; ACE needs only 22.5+ | External runtime; not bundled in archives |
| npm | Local build fallback/development | Not required by an already packaged runtime |
| Archive and SHA-256 support | Graph artifact install | Platform package integrity checks |

Where a PowerShell and a Bash block stand side by side, use the PowerShell one on
Windows. The `.sh` scripts are for Linux and macOS and judge a Windows installation
wrongly.

If Windows answers `running scripts is disabled on this system`, write `npx.cmd`
instead of `npx`, or start a script with
`powershell -ExecutionPolicy Bypass -File .\install.ps1 …`.


## Presets are desired state

The canonical preset membership comes from
[`scripts/components.json`](../scripts/components.json):

| Preset | Desired components |
|---|---|
| `minimal` | `afyx-efficient-coding` (1 component) |
| `recommended` | `afyx-efficient-coding`, `afyx-graph`, `afyx-context`, `afyx-forge`, and Windows-only `afyx-usage-intelligence` (5 universal components; Odoo optional) |
| `full` | All 8 registered components (adds `afyx-engineering-expert`, `afyx-ui-architect`, and `afyx-odoo-engineering`; installation does not grant blanket MCP authorization or autonomous execution) |
| `custom` | Exactly the repeated explicit component IDs |

On Linux/macOS, Windows-only Usage Tracking is `NOT_APPLICABLE`, not a failed
installation. Context and Forge are installed by `recommended` and `full` but execute only when
eligible and authorized; explicit OFF remains authoritative.
Components outside the desired plan are preserved, not removed.

For selected and healthy ACE installations, Forge planning and modular routing now
use a **default-enabled, invoke-only-when-needed** policy. Graph's own answers
[stay whole by default](#kit-managed-runtime). See
[Default Enablement & Provider Discovery Contract](AFYX_INSTALLER_DEFAULT_ENABLEMENT_CONTRACT.md)
for the current implementation boundary and required validation. When the
selected ACE or Forge runtime is installed through the Windows Kit wizard,
its owned on-demand companion skill is registered under the chosen provider
skill roots; explicit component uninstall removes owned companions. IDE-only
host detection never bypasses CLI requirements for supported MCP registration.

## Provider-aware onboarding

Codex remains the default provider. Provider adapters are not Kit components, and
shared runtimes are installed once. MCP registration scopes and skill scopes are
governed separately by each host's verified discovery contract:

| Provider | Supported MCP Scope | MCP Config Path | Supported Skill Scopes | Skill Root(s) |
|---|---|---|---|---|
| **Codex** | `global` only | `~/.codex/config.toml` | `global`, `workspace` | `~/.agents/skills`; `~/.codex/skills` only with another `--skills-root` |
| **Antigravity** | `global` only | `~/.gemini/config/mcp_config.json` | `global`, `workspace` (skills-only) | Global: `~/.gemini/config/skills/` (plus compatibility roots); Workspace skills-only: `<workspace>/.agents/skills/`, or the shared `~/.agents/skills` when Codex uses AFYX too |
| **Claude Code** | `global`, `workspace` | Global: `~/.claude.json`; Workspace: `<workspace>/.mcp.json` | `global`, `workspace` | Global: `~/.claude/skills`; Workspace: `<workspace>/.claude/skills` |
| **Claude Desktop Chat** | `global` | `Claude/claude_desktop_config.json` in the platform configuration directory | Manual upload | `desktop-skills/` under `AFYX_INSTALL_ROOT` (default `~/.afyx`) |

Codex and Antigravity both read `~/.agents/skills`, and Codex loads nothing for
`$name` when it finds two skills with that name. At workspace scope the two
therefore share the copy in `~/.agents/skills`. An unchanged AFYX copy in the
project moves to the backups; a changed one stays, and the installer names it.
`~/.afyx/shared-skills-hosts` records which hosts use the shared copy.
Uninstalling one of them keeps the copy, and it is removed with the last one.

Any MCP selection containing Codex or Antigravity must use `global`. Requesting
Antigravity MCP at `workspace` scope is rejected fail-closed with
`PROVIDER_SCOPE_UNSUPPORTED` before any partial installation or configuration
mutation (AFYX never silently redirects an explicit `workspace` request into
global scope). Workspace-only skill installation for Antigravity remains
supported when MCP registration is skipped (`-SkipGraphMcp` / `--skip-graph-mcp`
or `--skip-provider-configuration`).

Global MCP entries (`afyx_graph` and `afyx_workflow`) do not pin a stale
`--project-root`: project context is resolved dynamically from the active
workspace (MCP `rootUri`/`workspaceFolders`, `AFYX_PROJECT_ROOT`, or validated
project working directory) and fails closed (`PROJECT_CONTEXT_REQUIRED`) when no
valid project context can be established.

Historical AFYX-owned workspace MCP files (`<workspace>/.agents/mcp_config.json`
from earlier builds) are flagged by `doctor` / inspection and cleaned during
`uninstall`, which preserves all foreign entries and ownership boundaries.

```powershell
# Codex + Antigravity use the compatible global/user scope
.\install.ps1 -Preset full -Provider codex,antigravity `
  -ProviderScope global

# Claude Code supports project-local MCP configuration
.\install.ps1 -Preset full -Provider claude `
  -ProviderScope workspace -WorkspaceRoot C:\path\to\your-project

# Antigravity workspace-only skills (without workspace MCP)
.\install.ps1 -Preset recommended -Provider antigravity `
  -ProviderScope workspace -WorkspaceRoot C:\path\to\your-project -SkipGraphMcp

# Preview and verify the same global multi-provider selection
.\install.ps1 -WhatIf -Preset full -Provider codex,antigravity,claude -ProviderScope global
.\verify.ps1 -Preset full -Provider codex,antigravity,claude -ProviderScope global
```

```bash
./install.sh --preset full --provider codex,antigravity,claude --provider-scope global
./install.sh --preset full --provider antigravity --provider-scope global
```

The installer and lifecycle support Codex, Antigravity, and Claude Code (supporting both
standalone CLI and VS Code extension-only configurations). Antigravity MCP is
registered exclusively in global `~/.gemini/config/mcp_config.json`, while
global Antigravity skills are projected to `~/.gemini/config/skills/` (and
compatibility paths under `<GEMINI_HOME>`). Workspace-only Antigravity skills
may be installed to `<workspace>/.agents/skills/` without registering workspace
MCP. Claude Code configuration uses `~/.claude.json` or
workspace `.mcp.json`. The installer preserves unrelated JSON and
refuses foreign `afyx_graph`, malformed, reparse-point, or ambiguous legacy
configuration. A global MCP change requires restarting the host. Usage Tracking
is Codex-only and is excluded when Antigravity or Claude Code is the only selected provider.
Note on test status: The regression suite uses hermetic mock-provider harnesses
to validate config file serialization, schema contracts, and isolation boundaries.
One real session each of Codex CLI, Claude Code, and Antigravity CLI passed with an earlier
2.0.0 candidate; see [Product evidence](PRODUCT_EVIDENCE.md).

### Use AFYX only in the projects that need it

With `--provider-scope global`, the command-line default, the host loads AFYX in every session: the skill descriptions, the MCP servers, and on Claude Code a short block in `CLAUDE.md`. A task that needs none of it still carries that text and starts the servers.

On Claude Code you can keep every other project native:

```bash
# Only if AFYX is already installed globally. The runtimes and project indexes stay.
npx afyx-engineering-kit uninstall --provider claude --provider-scope global --remove-provider-configuration

# In each project that should have AFYX
npx afyx-engineering-kit install --preset recommended --provider claude --provider-scope workspace --workspace-root .
```

To go back, run the same two commands with the scopes exchanged: remove `workspace` in the project, then install `global`. A global install started inside such a project is refused until the project entries are removed. With `workspace` scope AFYX writes nothing to `CLAUDE.md`.

For one session on a global installation:

| Host | Start the session with |
|---|---|
| Claude Code | `AFYX_GRAPH_OPT_IN=0` in the environment. Graph then shows no tools and no instructions; `claude --strict-mcp-config` skips every MCP server |
| Codex CLI | `codex -c mcp_servers.afyx_graph.enabled=false -c mcp_servers.afyx_workflow.enabled=false` |

On Linux and macOS, installing and removing `afyx_workflow` uses the same
scopes as on Windows. Claude Code supports the workspace and global scopes.
Codex, Antigravity, and Claude Desktop support the global scope.

AFYX registers MCP only globally for Codex and Antigravity, so the per-project form is not available there.

### Claude Desktop and team workspaces

Select `--provider claude-desktop --provider-scope global` with a preset that includes Graph to register the Desktop MCP servers. AFYX resolves the configuration in `%APPDATA%` or the discovered MSIX package cache on Windows, `~/Library/Application Support` on macOS, and `$XDG_CONFIG_HOME` or `~/.config` on Linux. It preserves foreign entries and backs up the configuration before an owned change. Restart Claude Desktop, then upload the generated skill ZIPs in **Settings → Capabilities → Skills**. The local Code tab can use the native Claude skill directory. CLI and IDE detection are separate from account authentication.

For Claude Code workspace scope, select `--provider claude --provider-scope workspace --workspace-root <path>`. By default the workspace `.mcp.json` uses this machine's absolute Node.js and runtime paths, so it works immediately for the installing user but should not be committed for a team. Claude Code offers the skills of the project, but `afyx_workflow` looks for skills only in the home folder of the provider and reports the ones of the project as `NOT_INSTALLED`.

For a team repository, add `--portable-workspace` (`-PortableWorkspace` on Windows). The entry then uses `node` and `${AFYX_GRAPH_RUNTIME_ROOT}` (plus `${AFYX_HOST_BRIDGE_RUNTIME_ROOT}` and `${AFYX_INSTALL_ROOT}` for Workflow entries). Every Claude session environment must define those variables persistently — a user environment variable or shell profile, followed by a restart of the Claude host. Verification checks the real session environment and reports `CONFIGURED_ACTION_REQUIRED` (`ENV_REQUIRED`) with the exact variables when they are missing. Review and commit `.mcp.json`, `.claude/skills/`, and `.claude/.afyx-provider-ownership.json` if the team wants AFYX to manage those shared entries.

Claude Code asks for per-project approval before it launches workspace MCP servers; until then verification reports `CONFIGURED_ACTION_REQUIRED` (`APPROVAL_REQUIRED`). Cloud sessions need Node and the selected AFYX runtimes provisioned in their own environment.

For Claude Agent SDK use, load user settings explicitly and configure the Graph runtime path for the SDK process.

```javascript
import { query } from '@anthropic-ai/claude-agent-sdk';
import { join } from 'node:path';

const options = {
  settingSources: ['user'],
  mcpServers: {
    afyx_graph: {
      type: 'stdio',
      command: 'node',
      args: [join(process.env.AFYX_GRAPH_RUNTIME_ROOT, 'current', 'lib', 'dist', 'bin', 'afyx-graph.js'), 'serve', '--mcp'],
    },
  },
};
const run = query({ prompt: 'Find the tests affected by the current source changes.', options });
```

Preview with `-WhatIf` / `--dry-run`; verification accepts the same provider and
scope arguments. Remove provider configuration only when explicitly requested:

```powershell
.\uninstall.ps1 -RemoveProviderConfiguration -Provider antigravity -ProviderScope global
.\uninstall.ps1 -RemoveProviderConfiguration -Provider codex,antigravity,claude -ProviderScope global
```

```bash
./uninstall.sh --remove-provider-configuration --provider antigravity --provider-scope global
```

Removing a host's whole configuration also removes the Context and Forge skills
AFYX placed there; the runtimes stay. With `--component`, only the named skills go.

Removal requires a matching Afyx ownership marker. A matching but unowned entry
is preserved and reported as blocked. Backups remain under `AFYX_BACKUP_ROOT` or
the default `~/.afyx/backups`; restore the most recent component directory to its
documented skill root if rollback is needed.

Skill backup rotation verifies the replacement copy before pruning history. The
default retention limit of 20 applies to completed, digest-verified AFYX backups;
foreign, legacy/unverified, modified, and active rollback backups are preserved
and excluded from pruning. A failed copy or verification preserves existing
history. Concurrent backup operations fail closed on a component lock; an
interrupted operation's lock and protected backup require inspection before
recovery. Symlinked or reparse-point backup paths are rejected.

## Windows Native / PowerShell

### Interactive installer

Run the Windows installer without selection flags from an attached terminal to
open the native Afyx wizard:

```powershell
.\install.ps1
```

The guided installer has four steps: Host, Kit, Review, and Install. Use Up/Down
to move, Space to select, Enter to continue, and Esc to go back. Hosts that are
ready are selected already; clear them all to install without host setup. Nothing
is written until you approve the plan in Review. A plan that changes after your
review is shown again, and the last screen reports the verified result. Forge Core is approved only for bounded local
assistive planning; the historical 36-cell campaign remains `NOT_RUN`, and
autonomous execution is forbidden. Afyx Context remains optional
to install. Healthy selected Context and Forge runtimes receive on-demand
provider skill companions on the supported host surfaces. Context route
planning is default-enabled, and Graph's own answers
[stay whole by default](#kit-managed-runtime).

On terminals with 24-bit colour the guided installer paints its own dark
background while it runs; other commands keep your terminal's background.
Set `NO_COLOR=1` for monochrome output. Redirected streams, CI, unsupported
terminals, and explicit read-only commands use the same facts in deterministic
plain text. Windows PowerShell 5.1 remains supported, except for Codex with
`recommended` or `full`, which needs PowerShell 7. A terminal without advanced key
handling uses numbered prompts instead.

Explicit automation remains unchanged and bypasses the wizard:

```powershell
.\install.ps1 -ValidateOnly
.\install.ps1 -WhatIf -Preset recommended
.\install.ps1 -Preset recommended -Provider codex -Confirm:$false
```

`-ValidateOnly` and `-WhatIf` never prompt or mutate. Cancellation before the
confirmation boundary leaves component and provider configuration unchanged.
Status labels distinguish healthy/no-change components from skipped attempts,
planned work, blocked work, updates, and restart requirements. An installed
optional component outside the selected preset is reported as `EXTRA` and is
preserved; it is not treated as a failure or silently removed.

### Single-binary Windows installer (`AfyxSetup.exe`)

For environments where cloning the repository is not preferred, the single-binary
Windows Alpha bootstrapper packages the clean 8-component offline distribution
into an executable:

```powershell
# Guided installer from standalone package
.\AfyxSetup.exe

# Non-interactive discovery check
.\AfyxSetup.exe -ValidateOnly

# Install specific preset with provider integration
.\AfyxSetup.exe -Preset recommended -Provider codex,antigravity

# Verify existing installation integrity
.\AfyxSetup.exe --verify -Preset recommended

# Extract embedded payload without executing
.\AfyxSetup.exe --extract C:\AfyxPayload

# Safe uninstallation
.\AfyxSetup.exe --uninstall
```

#### Checksum and artifact verification

Verify the executable before execution using the accompanying checksum files:

```powershell
# Verify SHA-256 hash
Get-FileHash .\AfyxSetup.exe -Algorithm SHA256
Get-Content .\AfyxSetup.exe.sha256
Get-Content .\SHA256SUMS
```

The accompanying `build-manifest.json` provides machine-readable metadata binding
the executable and payload digests to the exact Git `source_revision`,
distribution channel (`stable` for 2.0.0), and component inventory. Note that the
binary is currently an unsigned technical alpha candidate (`code_signing: UNSIGNED_ALPHA_CANDIDATE`).

### Clone and inspect

```powershell
git clone https://github.com/a5zero7/afyx-engineering-kit.git
Set-Location afyx-engineering-kit
git status --short
.\install.ps1 -ValidateOnly
.\install.ps1 -WhatIf -Preset recommended
```

`-ValidateOnly` performs inventory/validation. `-WhatIf` previews the selected
PowerShell plan. Neither is an installation acceptance result.

### Install a preset

```powershell
.\install.ps1 -Preset minimal
.\install.ps1 -Preset recommended
.\install.ps1 -Preset full
```

Run one of these, not all three. For Codex, run `recommended` and `full` in
PowerShell 7 (`pwsh`). Full may configure the Afyx-owned Graph MCP entry
through `codex mcp` and update user PATH for the Graph launcher. Opt out explicitly:

```powershell
.\install.ps1 -Preset full -SkipGraphMcp -SkipGraphPathUpdate
```

### Install selected components

```powershell
.\install.ps1 -Preset custom -CustomComponent afyx-efficient-coding,afyx-graph
```

ACE is a managed explicit option:

```powershell
.\install.ps1 -Preset custom -CustomComponent afyx-context -Confirm:$false
```

One component can also be installed, updated, or repaired without a preset:

```powershell
.\install.ps1 -ComponentAction afyx-context=install -Confirm:$false
```

Such a run leaves a receipt without a preset, so a later `update` stops with
`AFYX_RECEIPT_UNVERIFIED`. Run `install` with your preset once and `update` works
again.

A preset is immutable for one operation; do not combine it with component actions
or force replacement.

## Linux / Bash

```bash
git clone https://github.com/a5zero7/afyx-engineering-kit.git
cd afyx-engineering-kit
./install.sh --validate-only
./install.sh --dry-run --preset recommended
./install.sh --preset recommended
```

Explicit selection:

```bash
./install.sh --preset custom \
  --custom-component efficient-coding \
  --custom-component afyx-graph

./install.sh --preset custom --custom-component afyx-context
```

Skip Graph MCP registration when required:

```bash
./install.sh --preset full --skip-graph-mcp
```

## macOS / Bash

Use the same Bash entrypoints as Linux:

```bash
xcode-select -p >/dev/null 2>&1 || echo "Install Apple Command Line Tools first"
git clone https://github.com/a5zero7/afyx-engineering-kit.git
cd afyx-engineering-kit
./install.sh --validate-only
./install.sh --dry-run --preset recommended
./install.sh --preset recommended
```

The scripts remain Bash 3.2 compatible. The npm package contains the Graph archives
for both macOS architectures, and CI installs them on macOS. No external pilot has
used them yet.

## What installation owns

Default locations:

| Asset | Default location | Override |
|---|---|---|
| Skills | `~/.agents/skills/<component>` | `-SkillsRoot` / `--skills-root` |
| Graph runtime | `~/.afyx/graph` | process environment `AFYX_GRAPH_RUNTIME_ROOT` |
| ACE runtime | `~/.afyx/context` | `-ContextRuntimeRoot`, `--context-runtime-root`, or `AFYX_CONTEXT_RUNTIME_ROOT` |
| Backups | `~/.afyx/backups/<component>` | `AFYX_BACKUP_ROOT` |
| Codex home | `~/.codex` | existing `CODEX_HOME` |

The Kit does not take ownership of credentials, provider/model selection,
unrelated MCP entries, existing project indexes, or foreign targets.
Skill ownership is recorded in `.afyx-install.json`; runtime ownership uses
component metadata. Canonical containment, symlinks/reparse points, markers, and
content integrity are checked before replacement/removal.

## Graph installation and project initialization

Graph is installed as a runtime, not a skill. The installer prefers a matching
platform artifact, validates checksum and metadata, and can fall back to a clean
local build from the checked-out source. Use:

```powershell
.\install.ps1 -Offline -ComponentAction afyx-graph=install
.\install.ps1 -NoBuildFallback -ComponentAction afyx-graph=install
```

```bash
./install.sh --offline --component afyx-graph=install
./install.sh --no-build-fallback --component afyx-graph=install
```

Dirty source is rejected for fallback unless the operator explicitly supplies
`-AllowDirtySource` / `--allow-dirty-source`; doing so weakens reproducible
provenance and should be recorded.

After installation, project initialization is a separate operation:

```bash
afyx-graph init /absolute/project --yes
afyx-graph status /absolute/project
```

This creates or updates project state only when requested. Installation itself
does not initialize customer repositories.

### External Graph state

Use an absolute, dedicated external state directory for a read-only corpus:

```powershell
$env:AFYX_GRAPH_STATE_DIR = 'D:\AfyxState\project-a'
afyx-graph init 'D:\Source\project-a' --yes
afyx-graph status 'D:\Source\project-a'
```

```bash
export AFYX_GRAPH_STATE_DIR="$HOME/.local/state/afyx/project-a"
afyx-graph init "$HOME/src/project-a" --yes
afyx-graph status "$HOME/src/project-a"
```

Use the same environment for CLI and MCP. The directory must be outside the
project, non-overlapping, writable, free from alias/symlink/reparse ambiguity,
and empty or already bound to that exact canonical root. Invalid state fails
closed and never falls back to project-local state.

## ACE standalone versus Kit-managed

### Kit-managed runtime

`recommended` and `full` include `afyx-context`. To verify it on its own, use a
matching Custom plan:

```powershell
.\verify.ps1 -Preset custom -CustomComponent afyx-context
```

```bash
./verify.sh --preset custom --custom-component afyx-context
```

Graph answers stay whole by default. Only a Graph server that runs without the
shared daemon (`AFYX_GRAPH_NO_DAEMON=1`) uses an installed Context to shorten an
`inventory`, `callers`, `callees`, or `impact` answer of 24 KB to 1 MB, when at least
15% of it repeats. It then lists `afyx_graph_ace_recover`, which returns the full
text; `AFYX_CONTEXT_OPT_IN=0` turns this off. The JavaScript consumer that `afyx-context`
offers to other programs is separate: it stays off until a program creates it with
`enabled: true` and an owned absolute state directory.

### Source development

From `afyx-context/`:

```bash
npm ci
npm run build:clean
npm test
npm pack --dry-run
```

This builds/tests source; it is not a managed installation. Use the Kit entrypoint
for runtime lifecycle behavior.

## Browser DevTools

Use Node.js with native WebSocket support and a local Chromium-family browser. The engine searches standard Chromium, Chrome and Edge locations. The host process can set `CHROME_PATH` to an approved executable. Browser discovery is lazy.

Enable Browser DevTools in the owned Host Bridge launch configuration with `--capabilities browser --browser-origins http://127.0.0.1:4173`. List exact origins separated by commas. CDP runs against task-owned profiles created under the OS temporary directory. The MCP contract is `AfyxBrowser/v1`.

The `afyx_browser` actions `locate`, `click`, and `control` accept `options.locator` with `role` and `name`, `label`, `text`, `css`, or `snapshotRef`. Set `options.frameScope` to `{"selector":"#customer-frame"}` or `{"frameId":"…"}` for a same-origin frame. Use an explicit `index` to disambiguate intentional matches. Each snapshot refreshes references. Request `mode: 'delta'` with the last compatible `sinceEpoch` to get changes, removals, and refreshed references.

`control` supports `text`, `select`, `check`, `uncheck`, `autocomplete`, `date`, `upload`, and `press`. `runScenario` accepts an ordered `options.steps` array and returns JSON and Markdown. The following assertion checks a visible button.

```json
{"action":"assert","options":{"action":"assertVisible","locator":{"role":"button","name":"Save"}}}
```

`inspectUi` measures accessible names, contrast, target size, obscured controls, and overflow on the selected page. Keyboard, responsive, and performance checks are opt-in. See [UI Assurance](AFYX_UI_ASSURANCE.md).

Inspect application state after `UNCERTAIN_MUTATION_OUTCOME` before dispatching any further mutation.

Enable sensitive features explicitly in the trusted host configuration. `--browser-inspect-rpc` enables bounded redacted RPC errors. `--browser-source-map-root <workspace-dir>` enables local mappings when the loaded script matches the source artifact. `--browser-capture-evidence` and `--browser-export-root <dir>` enable masked PNG exports. Add `--browser-downloads` for bounded PDF, XLSX or CSV downloads. `--browser-upload-root <dir>` grants upload access under that root. `--browser-evaluation` grants explicit page evaluation. Use task-owned files and approved application origins. Screenshot masking targets visible content in trusted applications.

`traceStart` and `traceStop` report bounded synthetic lab observations. `tbtThroughCaptureMs` measures blocking from FCP through capture and can be absent when unsupported or truncated. Field INP and Lighthouse scores are outside this contract. `correlate` can corroborate a source match with an authorized installed Graph inventory. Its proposed steps are advisory.

Close the session with `{"action":"close"}`. To disable Browser DevTools, remove its capability and browser flags from the owned Host Bridge configuration and restart the host. Keep the provider configuration backup for rollback.

## Verification and result interpretation

```powershell
.\verify.ps1 -Preset full
.\scripts\afyx-doctor.ps1 -ProjectPath C:\src\project
```

On Linux and macOS:

```bash
./verify.sh --preset full
./scripts/afyx-doctor.sh --project /src/project
```

`verify` checks component state against a desired plan. Mandatory selected
components that are missing, drifted, or unverified fail. Pass the `--preset` you
installed: without it, Graph, Context, and Forge count as optional, so a damaged
runtime is only a warning and the exit code stays 0. Optional environment
capabilities are reported separately. For Graph MCP, distinguish:

- `MCP_NOT_CONFIGURED`: no Afyx entry was selected.
- `MCP_CONFIGURED`: configuration exists but live reachability was not proved.
- `MCP_REACHABLE`: initialize and tools/list handshake succeeded.
- `MCP_BLOCKED` / `MCP_HANDSHAKE_FAILED`: inspect the reported path/process error.
- `BROWSER_MASK_FAILED`: screenshot editable-node masking or restore failed closed.
- `BROWSER_LOCATOR_SCAN_LIMIT` / `BROWSER_LOCATOR_CANDIDATE_LIMIT` / `BROWSER_LOCATOR_TIMEOUT` / `AMBIGUOUS_LOCATOR`: browser locator scan cap (100,000), candidate cap (250), isolated-world timeout, or strict multi-match (`>=2 matches` when truncated).

Doctor is read-only and does not repair or synchronize Graph. Its lightweight
index diagnosis is not a substitute for `afyx-graph status` or a database query.

## Update

```powershell
.\update.ps1 -Preset recommended
.\update.ps1 -SkipSelfUpdate -ComponentAction afyx-context=update
```

```bash
./update.sh --preset recommended
./update.sh --skip-self-update --component afyx-context=update
```

By default the updater requires a clean Kit checkout and uses `git pull --ff-only`
before running the same lifecycle engine. Dirty source stops before installation.
`SkipSelfUpdate` / `--skip-self-update` intentionally uses the current checkout;
it does not reconcile that checkout.

The npm launcher has no git checkout, so `afyx-engineering-kit update` never
self-updates or contacts npm: it updates installed components to the version
bundled in the package that is running. To move forward, run a newer pinned
package, `npx afyx-engineering-kit@<version> update`, or install it globally first
with `npm install -g afyx-engineering-kit@<version>`. A component already newer
than the bundled one is not replaced unless `--allow-downgrade` or `--force` is given.
The installer names what it kept. This covers every place a component is installed,
including the skill copies in host folders. To go back to an older release completely,
run that release's package with `update --allow-downgrade`.

## Uninstall

Uninstall only components whose ownership can be proved:

```powershell
.\uninstall.ps1 -Component afyx-engineering-expert
.\uninstall.ps1 -RemoveAfyxContext
.\uninstall.ps1 -RemoveAfyxGraph
```

```bash
./uninstall.sh --component afyx-engineering-expert
./uninstall.sh --remove-afyx-context
./uninstall.sh --remove-afyx-graph
```

`--component` removes only the skill you name. The `--remove-…` options also remove
**all** AFYX skills of the host. To remove one runtime and keep the skills, use its own
installer; host entries that point to the runtime stay:

```powershell
.\scripts\install-afyx-context.ps1 -Uninstall
.\scripts\install-afyx-graph.ps1 -Uninstall
```

```bash
./scripts/install-afyx-context.sh --uninstall
./scripts/install-afyx-graph.sh --uninstall
```

Preview with `--dry-run` (`-WhatIf`). Removing Graph keeps project and external
indexes. Removing Context keeps its state folder. Retired IDs `prompt-master` and `headroom` are unsupported by
install, verify, and uninstall selection. Explicit requests fail before mutation;
existing external installations and configuration remain user-managed and untouched.

## Recovery and rollback

Install/update/repair stages a candidate, validates it, backs up the verified old
target, and promotes atomically. A failure attempts rollback. If interruption
leaves a deterministic owned recovery directory and no target, retry may restore
it. Foreign/missing/invalid ownership metadata or an ambiguous target+recovery
combination fails closed for manual inspection.

Recovery works per component, not for the whole kit. If one component fails, the
command returns a nonzero exit code. The failed component goes back to its previous
version, or stays absent on a first install. If only a host registration failed, the
new version stays. Components finished before the failure stay installed, the
installer names the main ones, and no new install receipt is written.

Fix the cause and run the same command again. Finished components keep the same
version and the rest is installed. After a run with `--component`, name only the
components that are not finished yet: `install` is refused for a healthy one.
`verify` shows what is missing or drifted in the meantime. To return everything to
the earlier release instead, run `update --allow-downgrade` from that release's
package.

Backups default to `~/.afyx/backups/<component>` with a default maximum of 20 per
component. At the limit the oldest completed, verified backups are removed; foreign,
changed, and active ones stay.
Do not copy a backup over an existing target; first prove the destination and
ownership boundary.

## Artifact integrity and provenance

SHA-256 proves byte integrity, not publisher identity. A release manifest binds
target, version, source revision, and digest. GitHub attestation can provide an
independent provenance signal when it is actually verified. Otherwise metadata
must continue to report publisher/build authenticity as `UNVERIFIED` rather than
inferring trust from a self-generated checksum.

## Common failures

| Symptom | Safe response |
|---|---|
| `UNKNOWN` or foreign ownership | Stop; inspect target/marker. Force is not proof of ownership. |
| Dirty Kit checkout during update | Review `git status`; commit/stash intentionally or use skip-self-update knowingly. |
| No matching Graph artifact | Permit clean local fallback with npm, or use no-build-fallback to stop. |
| Graph state path rejected | Correct absolute containment/binding; never delete or rebind foreign state automatically. |
| MCP handshake fails | Verify installed Node entrypoint, Codex CLI, and exact Afyx-owned MCP entry. |
| ACE lock recovery unsafe | Preserve lock/state; verify host/PID identity. Lock age alone is insufficient. |
| Interrupted swap is ambiguous | Preserve target and recovery directories and inspect ownership metadata before retry. |
| Full on Linux/macOS reports Usage Tracking N/A | Expected platform classification, not component failure. |

For read-only checks and project-detection semantics, continue with
[Diagnostics](DIAGNOSTICS.md). For feature-specific operation, see the
[Component Guide](COMPONENTS.md).
