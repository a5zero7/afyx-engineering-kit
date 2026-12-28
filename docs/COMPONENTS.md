# AFYX Engineering Kit: component guide

What each component does, when it runs, what it needs, and how far it has been
verified. New here? Start with [First use](GETTING_STARTED.md).

[`scripts/components.json`](../scripts/components.json) is the source of truth
for names, presets, platforms, and required files. Versions come from each
component's own metadata. Dated reports elsewhere in `docs/` are evidence of
their own revision and do not override this guide.

**Contract and implementation boundary:** the owner-approved [AfyxUniversalInterop/v1](AFYX_UNIVERSAL_COMPONENT_INTEROPERABILITY.md) defines **default-enabled discovery/integration for all installed Afyx-owned registry components**, including future components and passive, permission-gated Usage Tracking; tasks invoke only relevant capabilities. The six primary products remain the initial functional baseline, not a fixed allow-list. The AFYX-307/308/309 runtime implements deterministic discovery, selection, bounded adapter execution, real host adapters, and request/result contracts in `scripts/afyx-capability-orchestrator.mjs` and `scripts/afyx-host-adapters.mjs`. The installed component must still work alone; simple source edits invoke no unnecessary Afyx runtime.

## Component attributes

Product names are written "AFYX Engineering Kit" for the Kit and "Afyx ‹Name›"
for components. The identifiers in code font are stable: commands, package
names, MCP tool names, and schemas do not change with display names.

| Component | Role | Runs when | Does not run when | Needs |
|---|---|---|---|---|
| **Afyx Graph** `afyx-graph` | Structural code index: CLI, MCP, local viewer | A task asks about callers, dependencies, impact, or unfamiliar code | The file is known and the change is local | Node.js 22.13+, an initialized project |
| **Afyx Context Engine** `afyx-context` | Bounded views with exact recovery; ledger, memory, compaction | Output is large or repeated | Output is small, or is protected diagnostics or security evidence | Node.js 22.5+ |
| **Afyx Forge Core** `afyx-forge` | Task classification, plans, and completion checks | The task is complex and has no clear plan | The edit is routine | Node.js 22.5+ |
| **Afyx Efficient Coding** `afyx-efficient-coding` | Skill for implementation, debugging, and refactoring | You ask for it by name | Everyday edits; the host does not load it by itself | A host that loads skills |
| **Afyx Odoo Engineering** `afyx-odoo-engineering` | Skill for one detected Odoo version, 10–20 | The repository is Odoo | Any other repository | A host that loads skills |
| **Afyx Engineering Expert** `afyx-engineering-expert` | Skill for work that spans disciplines | Requirements, architecture, security, or operations must be weighed together | Narrow coding or Odoo questions | A host that loads skills |
| **Afyx UI Architect** `afyx-ui-architect` | Skill for interface design, review, and accessibility | The task is UI work | Backend, schema, infrastructure, or text-only edits | A host that loads skills; UI Assurance needs authorization |
| **Afyx Usage Intelligence** `afyx-usage-intelligence` | Local token and cost estimates | A supported session ends, or you run the report | Not on Windows, or Codex is not a selected provider | Windows, PowerShell 7+ |

| Component | Version | Maturity | Presets | Platforms | Turn off |
|---|---|---|---|---|---|
| `afyx-graph` | `2.1.0` | Technical Alpha | `recommended`, `full` | Windows x64, Linux x64, macOS | `AFYX_GRAPH_OPT_IN=0` |
| `afyx-context` | `2.1.0` | Stable | `recommended`, `full` | All | `AFYX_CONTEXT_OPT_IN=0` |
| `afyx-forge` | `1.0.0` | Stable, assistive only | `recommended`, `full` | All | `AFYX_FORGE_OPT_IN=0` |
| `afyx-efficient-coding` | `1.3.0` | Stable | `minimal`, `recommended`, `full` | All | Uninstall the skill |
| `afyx-odoo-engineering` | `1.3.0` | Stable | `full` | All | Uninstall the skill |
| `afyx-engineering-expert` | `1.0.0` | Stable; comparative acceptance pending | `full` | All | Uninstall the skill |
| `afyx-ui-architect` | `1.1.0` | Stable | `full` | All | Uninstall the skill; `AFYX_UI_ASSURANCE=0` for its checks |
| `afyx-usage-intelligence` | `1.0.0` | Windows only | `recommended`, `full` | Windows | `AFYX_USAGE_OPT_IN=0` |

Host support and what has been verified in a real session are listed once, in the
[README](../README.md#2-requirements-and-hosts). Installation, recovery, and
removal work the same way for every component; see the
[Installation Guide](INSTALLATION.md).

Five words describe a component's state, and they are not interchangeable:

| State | Meaning |
|---|---|
| **Installed** | Verified files are in place |
| **Available** | The host has discovered the component and it is healthy |
| **Authorized** | The host allows it to run in this project |
| **Selected** | The router chose it for this task |
| **Executed** | It ran and returned a result; only this counts as evidence of use |

> Installing `full` does not load every skill, grant MCP authorization, or enable
> autonomous execution. An `afyx-odoo-engineering` installed by an older
> `recommended` preset is kept as `EXTRA` during an upgrade until you remove it.

### Complete Product & Capability Coverage Matrix

| Product / Capability | Canonical Documentation | Actual Interface | Maturity / Support | Verified Example | Status |
|---|---|---|---|---|---|
| Afyx Graph | [`afyx-graph/engine/README.md`](../afyx-graph/engine/README.md) | CLI (`afyx-graph`), MCP (`afyx_graph_*`), Viewer | Alpha; Win/Linux/macOS | `afyx-graph status .` | Covered |
| Afyx Forge Core | [`afyx-forge/README.md`](../afyx-forge/README.md) | CLI (`afyx-forge`), Node API | Stable (Assistive-only) | `afyx-forge doctor` | Covered |
| Afyx Context Engine | [`afyx-context/README.md`](../afyx-context/README.md) | CLI (`afyx-context`), Node API | Stable; Win/Linux/macOS | `afyx-context reduce` | Covered |
| Afyx Efficient Coding | [`AFYX_EFFICIENT_CODING.md`](tool-guides/AFYX_EFFICIENT_CODING.md) | Agent Skill (`SKILL.md`) | Implemented; All hosts | `minimal`/`recommended`/`full` | Covered |
| Afyx Odoo Engineering | [`AFYX_ODOO_ENGINEERING.md`](tool-guides/AFYX_ODOO_ENGINEERING.md) | Agent Skill (`SKILL.md`) | Implemented; Odoo 10–20 | `full` / `--custom-component` | Covered |
| Afyx Engineering Expert | [`skills/afyx-engineering-expert/README.md`](../skills/afyx-engineering-expert/README.md) | Agent Skill (`SKILL.md`) | Stable; comparative acceptance pending | `full` / `--custom-component` | Covered |
| Afyx UI Architect | [`skills/afyx-ui-architect/SKILL.md`](../skills/afyx-ui-architect/SKILL.md) | Agent Skill (`SKILL.md`) | Stable | `full` / `--custom-component` | Covered |
| Afyx Usage Intelligence | [`AFYX_USAGE_INTELLIGENCE.md`](AFYX_USAGE_INTELLIGENCE.md) | PowerShell / Node (`usage.js`) | Windows-only (`NOT_AVAILABLE` Antigravity native) | `afyx-usage-doctor.ps1` | Covered |
| Work Ledger & Memory | [`afyx-context/README.md`](../afyx-context/README.md) | Node API (`work-ledger.js`, `memory.js`) | Alpha; Fail-closed trust | `WorkLedger.inspectReceipt` | Covered |
| Massive Context & CLI Compactor | [`afyx-context/README.md`](../afyx-context/README.md) | Node API (`massive-context.js`, `cli-compactor.js`) | Alpha; Bounded streaming | `retrieveLineRanges` / `compact` | Covered |
| Impact Simulator, DB Inspector, Env Preflight | [`AFYX_CROSS_REPO_CONTRACT_IMPACT.md`](tool-guides/AFYX_CROSS_REPO_CONTRACT_IMPACT.md) | Node API (`afyx-context`) | Alpha; Read-only contained | `npm test` in `afyx-context` | Covered |
| Migration Planner & API Contract Validator | [`afyx-forge/README.md`](../afyx-forge/README.md) | Node API / CLI (`afyx-forge`) | Alpha; Assistive-only | `npm test` in `afyx-forge` | Covered |
| Host Bridge & Capability Orchestrator | [`AFYX_UNIVERSAL_COMPONENT_INTEROPERABILITY.md`](AFYX_UNIVERSAL_COMPONENT_INTEROPERABILITY.md) | Node API (`scripts/`) | Implemented; Auth-gated | `executeAfyxCapabilityRoute` | Covered |
| Engineering Assurance | [`AFYX_PHASE7_ENGINEERING_ASSURANCE.md`](AFYX_PHASE7_ENGINEERING_ASSURANCE.md) | Node API (`scripts/`) | Implemented | `test_engineering_assurance.mjs` | Covered |
| UI Assurance (AUA) | [`AFYX_UI_ASSURANCE.md`](AFYX_UI_ASSURANCE.md) | Host Bridge (`ui-review`), `afyx_browser` (`inspectUi`) | Alpha; Auth-gated, read-only | `test_ui_assurance.mjs`, `test_ui_runtime_inspection.mjs` | Covered |
| Browser DevTools, Document Intelligence, GitHub, Execution, Security, Docs, Credential, Skill Host | [`AFYX_MB12_NATIVE_CAPABILITIES.md`](AFYX_MB12_NATIVE_CAPABILITIES.md), [`AFYX_BROWSER_CAPABILITY_MATRIX.md`](AFYX_BROWSER_CAPABILITY_MATRIX.md), [`AFYX_DOCUMENT_FORMAT_MATRIX.md`](AFYX_DOCUMENT_FORMAT_MATRIX.md), [`AFYX_NATIVE_SKILL_CREDENTIAL.md`](AFYX_NATIVE_SKILL_CREDENTIAL.md), [`AFYX_NATIVE_SKILL_HOST_ADAPTER.md`](AFYX_NATIVE_SKILL_HOST_ADAPTER.md) | Opt-in Host Bridge adapters | Opt-in; Explicit auth required | Contract & hermetic suites | Covered |

### Shared infrastructure and optional tooling

| Capability | Role | Availability |
|---|---|---|
| Kit lifecycle and capability router | Install, update, verify, doctor, discovery, and task-scoped routing | Cross-platform entrypoints; host support varies |
| [Afyx Usage Intelligence](AFYX_USAGE_INTELLIGENCE.md) (its Codex hook is described in [Usage Tracking](CODEX_USAGE_TRACKER.md)) | Local usage observability | Windows-only (`NOT_APPLICABLE` on Unix); selected by `recommended` / `full` |

## Afyx Graph

### Purpose

Afyx Graph is local structural code intelligence. It discovers eligible files,
extracts supported declarations and relationships, stores them in SQLite, and
exposes repository evidence through a CLI, an optional MCP server, and a local
viewer.

### Available capabilities

- Initialize, rebuild, sync, and report separate Git/content/extraction health.
- Search declarations and inspect a symbol with caller/callee context.
- Explore a concept with bounded source and call paths.
- Enumerate supported Python class assignments with explicit coverage/pagination.
- Analyze structural impact and select affected tests.
- Serve the `afyx_graph` MCP with tools named `afyx_graph_*`. Listed by default: `inventory`,
  `callers` (with `depth`, callers of callers by level), and `explore`. `AFYX_GRAPH_MCP_TOOLS`
  replaces that list.
- `callers` lists up to 100 callers unless `limit` says less. The title gives the total, and a
  note says how many are shown when that is not all.
- `explore` answers a question that only asks who calls, or is affected by, one named symbol with
  that same caller list instead of ranked source. If the question asks for more ("callers of X that
  pass null"), or may be about something else ("what depends on logging"), it gets the list and the
  source. Any other query gets ranked source. Name the file as `X in PATH`, `X (PATH)`, or `PATH:X`.
- A caller list by level says when more callers exist beyond the last level it followed.
- Use project-local `.afyx-graph-g2/` state or a bound external state directory.
- The MCP server opens the index, and starts its watcher or the shared daemon, on the first tool
  call. That call waits for a sync, about 0.2 seconds in direct mode and 0.35 with the shared daemon
  on a 1,692-file index; until then nothing updates the index in the background. If the sync takes
  over 30 seconds the call says
  the index is not ready; if it fails, the answer carries a warning and the next call retries.
- `Freshness` in `status` is git's verdict on commits and tracked files. On Windows git misses an edit
  that keeps both the size and the modification time. `status` finds such an edit from the file's
  change time and reports it as a pending change, and `afyx_workflow` then does not use the index;
  `Freshness` itself still says `FRESH`. The doctors use git only and do not see such an edit.
- Run daemon/MCP lifecycle and local viewer routes.

Basic operation:

```bash
afyx-graph init /absolute/project --yes
afyx-graph status /absolute/project
afyx-graph query MySymbol --path /absolute/project --json
afyx-graph explore "MySymbol request lifecycle" --path /absolute/project --max-files 5
afyx-graph impact MySymbol --path /absolute/project --depth 2
afyx-graph affected --path /absolute/project src/service.ts
```

In Git Bash on Windows, write `afyx-graph.cmd`.

For exact supported Python inventory:

```bash
afyx-graph inventory _inherit sale.order --path /absolute/project --scope addons
```

### State and configuration

The default effective state is `<project>/.afyx-graph-g2`. Graph 1.x used
`.afyx-graph`, which Graph 2 reads but never deletes. `AFYX_GRAPH_DIR` changes
only that project-relative directory name, and Graph 2 adds `-g2` to it. For a read-only corpus, set
`AFYX_GRAPH_STATE_DIR` to an absolute external directory before every CLI/MCP
invocation:

```powershell
$env:AFYX_GRAPH_STATE_DIR = 'D:\AfyxState\project-a'
afyx-graph init 'D:\Source\project-a' --yes
```

```bash
export AFYX_GRAPH_STATE_DIR="$HOME/.local/state/afyx/project-a"
afyx-graph init "$HOME/src/project-a" --yes
```

External state is bound to exactly one canonical project root. Empty, relative,
overlapping, aliased, foreign, malformed, or cross-project locations fail closed;
there is no silent fallback into the source tree.

Kit installation may configure the Codex MCP entry through the native `codex mcp`
interface. Use `-SkipGraphMcp` / `--skip-graph-mcp` to prevent this. To inspect a
provider snippet without writing configuration, use:

```bash
afyx-graph install --print-config codex
```

### Validation and limitations

Use `afyx-graph status` before relying on results. A `STALE`, incomplete,
unsupported, skipped, or ignored coverage dimension must remain visible in the
engineering conclusion. Graph is static structural evidence: runtime dispatch,
generated behavior, database state, permissions, and tests still require their
own evidence. Markdown and generic JSON are catalogued as metadata rather than
structurally indexed content.

Embedded git repositories inside an indexed project: a running watcher ignores
git's own metadata inside every `.git` (lock files, refs, objects) and reacts
only to working-tree files, the removal of an embedded `.git` entry, and the
scope files `info/exclude` and `config`. Every index and full sync records the commit
of each embedded repository next to the root commit, so a commit, checkout,
reset, or branch switch made inside one while no watcher runs is reported as
pending, and `freshness` turns `STALE`. An index written by an earlier release
holds no such commits: it is checked by a full scan, and its freshness reads
`UNKNOWN`, until the next ordinary `afyx-graph sync` records them. Known
limitations: an embedded repository tracked by the parent as a gitlink is not
covered by this check, and changing an embedded repository's exclude rules
while no watcher runs is reconciled only by the next full sync.

Troubleshooting:

- `not initialized`: run `init` for the exact project/state pairing.
- `STALE`: inspect pending changes, then run `sync` only when updating that index
  is intended.
- external-state ownership/path error: verify absolute canonical containment and
  `project.json`; do not delete or rebind foreign state automatically.
- Codex sometimes starts a turn without the Graph tools: it waits one second for optional
  MCP servers, and a busy machine can exceed that. On the test machine (12 logical processors, Codex
  0.177.3) every session had both AFYX servers when up to eight started at the same moment, and up to
  six with half of the processor busy. If tools are missing, set `mcp_optional_startup_grace_ms`
  (default `1000`) higher in the Codex `config.toml`; with `5000`, all of 16 sessions started together
  had both servers.
- MCP unavailable: run the Kit verifier and distinguish not configured, blocked,
  and failed handshake states.
- daemon shutdown/startup issue: preserve lock/registry evidence; do not kill a
  process based on PID alone.

Detailed implementation notes are in the [Graph README](../afyx-graph/engine/README.md).

## Afyx Engineering Expert

### Purpose and capabilities

Engineering Expert is one adaptive instruction skill, not 13 simultaneous agents.
It chooses a primary discipline and initially at most two supporting disciplines
from product, analysis, architecture, UX, software, AI/data, ERP, security,
reliability, database, and QA guidance. Six optional workflows cover discovery,
implementation, debugging, review, incident/reliability, and AI/data/ERP work.

Invoke it explicitly for substantive cross-disciplinary work:

```text
Use afyx-engineering-expert to review this payment-service change. Establish the
requirements, trust boundary, failure modes, data impact, and acceptance tests.
```

It composes with Efficient Coding for implementation and with Odoo Engineering
for release-specific Odoo facts. Graph is optional repository intelligence, not
an activation dependency.

### Installation, validation, and limitations

It is installed by Full or explicit component selection. Open a new
host session and verify it appears in the skill picker or invoke its exact name.
The skill has no runtime dependency, implicit network access, or hidden download.

It is an evidence-oriented instruction system, not a production certification.
Final Expert D.6 substantive acceptance, broad SME sign-off, and universal
framework expertise are not claimed. When repository or runtime evidence is
missing, its conclusions must say so.

Troubleshooting: remove duplicate same-named skill copies across user/project
scope, reopen the host session, and verify the installed `SKILL.md` metadata.
See the [Expert README](../skills/afyx-engineering-expert/README.md).

## Afyx Forge Core

### Assistive guidance runtime

Afyx Forge Core `1.0.0` is an independent, **assistive guidance** runtime in
`afyx-forge/` (`@afyx/forge-core`). The `afyx-forge` CLI and Node.js API
classify engineering tasks, select proportional policies, recommend source/Graph/
domain guidance, and produce investigation, validation, and completion plans.
It does **not** autonomously edit code, dispatch arbitrary agents, run a
benchmark model, or certify that a proposed task has been executed.

The installer puts the launcher in `~/.afyx/forge/bin`, which it does not add to `PATH`:

```bash
~/.afyx/forge/bin/afyx-forge --version
~/.afyx/forge/bin/afyx-forge doctor
~/.afyx/forge/bin/afyx-forge plan --task "Investigate cross-module authorization failure" --format markdown
```

`skills/afyx-forge/SKILL.md` is an optional, on-demand provider companion.
When ACE is installed and healthy, Forge planning may mark it available by
default; explicit `AFYX_CONTEXT_OPT_IN=0` disables this. Availability or
routing is **not** evidence that ACE ran or that Graph MCP output was intercepted.
Graph remains an optional source of structural evidence.

Forge Core is registered as `afyx-forge` in `scripts/components.json` and is
part of `recommended` and `full`. Select it alone with `--preset custom
--custom-component afyx-forge`. Standalone installers exist for Windows and Unix.

### Formal Forge evaluation remains gated

Separate from the Alpha guidance runtime, `evals/forge/` maintains B0–B5
candidates, deterministic fixtures, validation tools, controller and isolated
evaluation preparations. The **36-cell** campaign is still
`0/36 NOT_RUN`. The owner approved A8 only for the local, assistive planner;
autonomous execution is not authorized. Do not equate native CLI availability,
synthetic validation, or healthy CI with final Forge A8/A12 acceptance.

See [Forge Core README](../afyx-forge/README.md),
[Alpha product guide](AFYX_FORGE_CORE_ALPHA.md),
[A0–A3 contract](AFYX_FORGE_A0_A3_CONTRACT.md), and
[T09 readiness](AFYX_FORGE_T09_P0_READINESS.md).

## Afyx Context Engine

### Purpose and capabilities

ACE is a standalone local Node.js API/CLI for conservative reduction and
byte-exact recovery. It stores originals in a content-addressed state root,
verifies digests on retrieval, serializes local writers, and recovers only when
same-host process evidence safely proves a stale lock.

Two limits decide whether it helps. Output that contains a sign of an error, such as
the word "error", is returned whole, because diagnostics must not be shortened. Input
above 1 MB is refused. Most output of builds and tests therefore stays as it is.

The installer puts the launcher in `~/.afyx/context/current/bin`, which it does not
add to `PATH`:

```bash
~/.afyx/context/current/bin/afyx-context reduce --state /absolute/owned/state --owner owner-a \
  --session source-sha --input request.json --budget 16000
~/.afyx/context/current/bin/afyx-context get --state /absolute/owned/state --owner owner-a \
  --session source-sha --reference 'ace:v1:...'
```

API usage and input limits are documented in the [ACE README](../afyx-context/README.md).

### Kit and Graph integration

ACE lifecycle is `managed-optional`. It is part of `recommended` and `full`. To
select it alone:

```powershell
.\install.ps1 -Preset custom -CustomComponent afyx-context -Confirm:$false
```

```bash
./install.sh --preset custom --custom-component afyx-context
```

The `ace.integration/v1` optional-consumer contract and
`graph.ace.consumer/v1` bridge retain the complete Graph result as authoritative
fallback. Graph's own answers stay whole by default; the
[Installation Guide](INSTALLATION.md#kit-managed-runtime) names the one exception.
On-demand ACE discovery/guidance for a healthy, selected component may be enabled
without automatically reducing any output; explicit user/provider OFF settings
always override availability.

### Limitations and troubleshooting

ACE does not guarantee a context or token reduction. Unique/small content and a
recovery exchange can be net-negative. Protected diagnostic, security, and
source-evidence content remains inline. Coordination is local, not distributed;
state is plaintext and the operator owns access control and retention.

On `LOCK_TIMEOUT` or `LOCK_RECOVERY_UNSAFE`, inspect the recorded process/host
and preserve ambiguous artifacts. Do not delete a lock solely because it is old.
Owner/session mismatch and corrupt content fail closed by design.

## Efficient Coding

Efficient Coding 1.3.0 is a quality-first implementation workflow:
`GROUND → LOCATE → REPRODUCE → CHANGE → VALIDATE → REPORT`. It routes known-file
work directly, uses structural intelligence only when relationships matter, and
expands validation according to risk.

It is part of every preset and has no runtime dependency. It is loaded only when
you ask for it: `/afyx-efficient-coding` in Claude Code, `$afyx-efficient-coding` in
Codex. Its text therefore adds nothing to other requests there. Antigravity has no
documented setting for this and may still list it. Validation still depends on the target repository's actual
toolchain. See the [Efficient Coding Guide](tool-guides/AFYX_EFFICIENT_CODING.md) and
its authoritative [`SKILL.md`](../skills/afyx-efficient-coding/SKILL.md).

## Odoo Engineering

Odoo Engineering 1.3.0 provides version-aware source guidance for Odoo 10–20,
including ORM, models, views, reports, security, migrations, and debugging. It
selects exactly one target major version from repository/runtime evidence and
loads only that reference (or source plus target for migration work).

It is part of `full`, or selected with `--custom-component afyx-odoo-engineering`.
“Stable references” does not mean
every project customization is known: inspect inheritance, enterprise/community
edition, installed modules, ACL/rules, runtime registry, and database behavior
when material. See the [Odoo Engineering Guide](tool-guides/AFYX_ODOO_ENGINEERING.md) and
its authoritative [`SKILL.md`](../skills/afyx-odoo-engineering/SKILL.md).

## Kit installer, updater, verifier, and doctor

The Kit uses one component/control-plane contract across PowerShell and Bash.

| Surface | Role | Mutation |
|---|---|---|
| `install.ps1` / `install.sh` | Inventory, desired-state plan, staged install/repair/update | Only after selected/confirmed action |
| `update.ps1` / `update.sh` | Clean fast-forward self-update, then component lifecycle | Yes; dirty checkout stops before install |
| `verify.ps1` / `verify.sh` | Validate installed desired state and optional capabilities | No |
| `scripts/afyx-doctor.*` | Report host/component/project diagnostics | No |
| `uninstall.ps1` / `uninstall.sh` | Remove only ownership-verified selected components | Yes |

State is one of `NOT INSTALLED`, `HEALTHY`, `INCOMPLETE`, `INVALID`, `DRIFTED`,
or `UNKNOWN`. Foreign/unknown targets are preserved. Preview, ownership,
transaction, backup, rollback, and recovery behavior is detailed in the
[Installation Guide](INSTALLATION.md).

The POSIX Graph installer requires GitHub CLI attestation for GitHub release
downloads. Use `--require-attestation` to require it for other archive sources.
Verification must succeed on the exact archive before runtime promotion. A successful checksum alone does not establish publisher identity.

`uninstall` can trim backups as well. `--prune-backups` (`-PruneBackups`) keeps the
five newest completed, verified backups per selected AFYX skill.
`--purge-backups` (`-PurgeBackups`) removes all of them after confirmation
or explicit noninteractive authorization. Both are part of an uninstall, so the
selected skills are removed too. Both preserve foreign,
altered, and active rollback entries. Preview with `--dry-run` or `-WhatIf`.

## Usage Tracking

Usage Tracking is an optional Windows-only local toolset installed under the
Codex tools directory. It consumes Codex session events and can display a summary
through the global Stop hook; a VS Code watcher is retained for fallback/debug.
`recommended` and `full` select it on Windows when Codex is a selected provider,
and mark it not applicable on Linux/macOS.

It estimates token categories and API-equivalent cost from available local
events and a pricing table. It is not provider-authoritative billing, does not
reconstruct unavailable data, and can report partial/unavailable fields. Review
and trust hooks explicitly. See [Usage Tracking](CODEX_USAGE_TRACKER.md) and the [component README](../tools/afyx-usage-intelligence/README.md).

## Optional host integrations

- **Codex MCP:** Graph registration is optional, consented, and managed through
  the native Codex CLI. Conflicting/unproven entries are preserved.
- **ChatGPT Skills:** Expert can be packaged manually where account/workspace
  policy supports Skills upload. Kit installation does not perform that upload.

Provider, credentials, model, proxy, unrelated MCP entries, and external product
state are outside the Kit's ownership boundary. Retired external integrations
are not discovered or managed; existing user-owned installations remain untouched.

## Versi paket dan komponen

Versi npm Kit memakai SemVer; build pengembangan memakai akhiran `-dev.N` dan tidak dipublikasikan. Afyx Graph, Context, Forge, dan skill mempertahankan versi komponen sendiri pada metadata masing-masing. Untuk audit instalasi, periksa versi komponen, SHA sumber, dan checksum artefak pada manifest distribusi.
