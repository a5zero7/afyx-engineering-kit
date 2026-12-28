# AFYX Engineering Kit

**Quality First. Efficiency by Design.**

Local tools and skills that help AI coding agents work from evidence: a structural index of your repository, recoverable context reduction, bounded planning, and focused engineering skills. Each component works on its own, works with the others by contract, and runs only when a task needs it.

**Kit version 2.0.0.** The Kit version is `2.0.0`. Coming from 1.8.0 or earlier? Run `install` once instead of `update`, then read [Upgrading](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/INSTALLATION.md#upgrade-from-18).

[First use](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/GETTING_STARTED.md) · [Installation](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/INSTALLATION.md) · [Components](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/COMPONENTS.md) · [Changelog](CHANGELOG.md) · [Contributing](CONTRIBUTING.md)

---

## 1. What you get

| Need | Component | What it does |
|---|---|---|
| Find callers, dependencies, and affected tests | Afyx Graph | Indexes source locally and answers through CLI, MCP, and a local viewer |
| Keep large tool output out of the conversation | Afyx Context Engine | Returns a bounded view and keeps the exact original recoverable |
| Plan a substantial change | Afyx Forge Core | Classifies the task and proposes steps and checks; it never edits code |
| Make a scoped, validated code change | Afyx Efficient Coding | Skill: ground, locate, change, validate |
| Work on Odoo 10–20 | Afyx Odoo Engineering | Skill: guidance for the one version found in your repository |
| Review or build an interface | Afyx UI Architect | Skill, with UI Assurance checks when the host authorizes them |
| Reason across disciplines | Afyx Engineering Expert | Skill: picks the few disciplines a task needs |
| See local token usage | Afyx Usage Intelligence | Windows tool that reads local session records |

A simple edit in a known file uses none of the runtimes. The agent reads and edits the source directly.

---

## 2. Requirements and hosts

- **Node.js >= 22.13.0** for Graph; **>= 22.5.0** for the npm CLI, Context, and Forge.
- **Git** for source identity and freshness checks.
- **PowerShell 7** on Windows, for Codex with `recommended` or `full`: the usage tracker in these presets needs it.
- **An AI host**, optional. Use `--skip-provider-configuration` to install without one.

| Host | `--provider` | Supported integration | Real session, with an earlier 2.0.0 candidate |
|---|---|---|---|
| Codex | `codex` | Global MCP and skills | Passed on CLI 0.177.3 |
| Claude Code | `claude` | Global or workspace MCP and skills | Passed on CLI 2.1.346 |
| Antigravity | `antigravity` | Global MCP and skills | Passed on CLI 1.5.31 |
| Claude Desktop | `claude-desktop` | Global MCP; skills are uploaded by hand | None |

"Supported" means the installer can configure the host and automated tests cover the configuration. "Passed" means that in one session on Windows the host got the same results as AFYX run directly, for six requests. [Product evidence](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/PRODUCT_EVIDENCE.md) lists them.

| Platform | Automated tests | Notes |
|---|---|---|
| Windows x64, Linux x64 | Yes | Graph runtime included in the npm package |
| macOS ARM64, macOS Intel | Yes | Graph runtime included; no external pilot yet |
| Other architectures | No | Graph archive not included |

---

## 3. Install

Preview first. A dry run lists every component, prerequisite, and destination, and changes nothing.

```bash
npx afyx-engineering-kit@2.0.0 install --preset recommended --provider codex --dry-run
npx afyx-engineering-kit@2.0.0 install --preset recommended --provider codex --non-interactive
npx afyx-engineering-kit@2.0.0 verify --preset recommended --provider codex
```

Replace `codex` with your host, or use `--skip-provider-configuration` in place of `--provider codex`. Run `install` with no options in a terminal for the guided installer. Restart the host session afterwards so it loads the new components.

| Preset | Components | Contents |
|---|---|---|
| `minimal` | 1 | Efficient Coding, used when you ask for it |
| `recommended` | 5 | Efficient Coding, Graph, Context, Forge, and Usage Intelligence (Windows with Codex selected) |
| `full` | 8 | `recommended` plus Odoo Engineering, Engineering Expert, and UI Architect |
| `custom` | Your choice | Repeat `--custom-component <id>` |

Installing a component does not authorize it to run. No preset grants MCP permissions, workspace trust, or autonomous execution.

---

## 4. First task

```bash
cd your-project
afyx-graph init --yes        # build the local index
afyx-graph status            # check that it is complete and current
afyx-graph explore "how does login work"
```

In Git Bash on Windows, write `afyx-graph.cmd`.

Then ask your agent something that crosses files, for example: *"Use Afyx Graph to list what calls `createOrder` and which tests cover it."* The answer should name files and lines you can open.

[First use](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/GETTING_STARTED.md) walks through a simple edit, a cross-file question, a UI review, and an Odoo task, and shows how to tell whether a component really ran.

---

## 5. Day-to-day commands

| Command | Purpose |
|---|---|
| `doctor` | Read-only check of the environment and installed components |
| `verify` | Check installed components against a preset |
| `update` | Update installed components to the version in the package you run; needs an existing installation |
| `uninstall` | Remove AFYX-owned components; `--dry-run` shows what would go |
| `clean` | Remove inactive temporary files that AFYX created |
| `trace` | Show local invocation records (`trace summary`) |

**Turn a component off** without removing it: set `AFYX_GRAPH_OPT_IN=0`, `AFYX_CONTEXT_OPT_IN=0`, `AFYX_FORGE_OPT_IN=0`, `AFYX_CONTEXT_MEMORY=0`, or `AFYX_UI_ASSURANCE=0` for the host.

**Keep other projects native:** on Claude Code, install with `--provider-scope workspace` so that AFYX loads only in the projects you choose. [How to switch](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/INSTALLATION.md#use-afyx-only-in-the-projects-that-need-it)

**Update:** `npx afyx-engineering-kit@<version> update`. There is no self-update over the network.

**Roll back:** every replacement is backed up and restored automatically if it fails. To return to an older version, run that version's package with `update --allow-downgrade`.

**Remove:**

```bash
npx afyx-engineering-kit@2.0.0 uninstall --dry-run
npx afyx-engineering-kit@2.0.0 uninstall --non-interactive                        # skills only
npx afyx-engineering-kit@2.0.0 uninstall --all --purge-backups --non-interactive  # also runtimes, host entries, and backups
npm uninstall -g afyx-engineering-kit                                             # if installed globally
```

Project indexes stay in your projects. Remove one with `afyx-graph uninit`. Context state, trace records, and usage logs also stay, in `~/.afyx` and `~/.codex/tools`; delete them by hand if you no longer need them.

---

## 6. Components

[`scripts/components.json`](scripts/components.json) is the source of truth for names, presets, and platforms.

| Component | Type | Version | Maturity | Presets | Guide |
|---|---|---|---|---|---|
| [Graph](afyx-graph/engine/README.md) (`afyx-graph`) | Runtime | `2.1.0` | Technical Alpha | `recommended`, `full` | [README](afyx-graph/engine/README.md) |
| [Context](afyx-context/README.md) (`afyx-context`) | Runtime | `2.1.0` | Stable | `recommended`, `full` | [README](afyx-context/README.md) |
| [Forge](afyx-forge/README.md) (`afyx-forge`) | Runtime | `1.0.0` | Stable, assistive only | `recommended`, `full` | [README](afyx-forge/README.md) |
| [Efficient Coding](skills/afyx-efficient-coding/SKILL.md) (`afyx-efficient-coding`) | Skill | `1.3.0` | Stable | all | [Guide](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/tool-guides/AFYX_EFFICIENT_CODING.md) |
| [Odoo Engineering](skills/afyx-odoo-engineering/SKILL.md) (`afyx-odoo-engineering`) | Skill | `1.3.0` | Stable | `full` | [Guide](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/tool-guides/AFYX_ODOO_ENGINEERING.md) |
| [Engineering Expert](skills/afyx-engineering-expert/SKILL.md) (`afyx-engineering-expert`) | Skill | `1.0.0` | Stable; comparative acceptance pending | `full` | [README](skills/afyx-engineering-expert/README.md) |
| [UI Architect](skills/afyx-ui-architect/SKILL.md) (`afyx-ui-architect`) | Skill | `1.1.0` | Stable | `full` | [UI Assurance](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/AFYX_UI_ASSURANCE.md) |
| [Usage Intelligence](tools/afyx-usage-intelligence/README.md) (`afyx-usage-intelligence`) | Tool | `1.0.0` | Windows only | `recommended`, `full` | [Guide](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/AFYX_USAGE_INTELLIGENCE.md) |

<details>
<summary>Capabilities inside these components, and how they connect</summary>

```mermaid
flowchart LR
  Host["AI host"] --> Skills["Skills"]
  Host --> Bridge["Host Bridge and capability router"]
  Bridge --> Graph["Afyx Graph"]
  Bridge --> Context["Afyx Context Engine"]
  Bridge --> Forge["Afyx Forge Core"]
  Bridge --> Native["Opt-in: browser, documents, UI Assurance"]
```

| Capability | Owner | Purpose |
|---|---|---|
| `afyx-work-ledger`, `afyx-memory` | Context | Task receipts and project notes |
| `afyx-massive-context`, `afyx-cli-compactor` | Context | Bounded file slices and recoverable CLI output |
| `afyx-impact-simulator`, `afyx-db-inspector`, `afyx-env-preflight` | Context | Change impact, read-only SQLite inspection, prerequisite checks |
| `afyx-migration-planner`, `afyx-api-contract-validator` | Forge | Migration plans and OpenAPI, GraphQL, and Protobuf checks |
| Browser DevTools, documents, UI Assurance, execution, GitHub | Kit | Opt-in [native capabilities](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/AFYX_MB12_NATIVE_CAPABILITIES.md) that need explicit authorization |

These are library and Host Bridge interfaces, not subcommands of `afyx-engineering-kit`. `afyx_workflow` returns its complete envelope by default; `detail: "compact"` or `AFYX_WORKFLOW_DETAIL=compact` lists only the components involved. Context runs in-process; `AFYX_CONTEXT_EXECUTION=subprocess` isolates each reduction.

</details>

---

## 7. Limits

- Graph is static evidence. Runtime dispatch, generated behavior, and database state need their own checks.
- Context can cost more than it saves on small or unique content. It returns output that contains errors whole and refuses input above 1 MB.
- Forge plans; autonomous execution remains blocked by contract.
- UI Assurance measures specific rules. It is not a WCAG conformance claim, and its accuracy has not been independently evaluated.
- Usage figures are local estimates, not provider billing. Antigravity native telemetry is `NOT_AVAILABLE`.
- [Product evidence](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/PRODUCT_EVIDENCE.md) lists what was measured, against what, and what was not. No general token, cost, or speed saving is claimed: in a live comparison on eight small tasks, the native agent was as correct and cost less.

The package has no external runtime dependencies. Installers reject symlinked or foreign targets and preserve entries they do not own.

---

## 8. Troubleshooting

| You see | Do this |
|---|---|
| `NOT READY` from `doctor` | Resolve the `[FAIL]` lines, then run it again |
| `AFYX_RECEIPT_UNVERIFIED` from `update` | There is no matching installation, it was made by 1.8.0 or earlier, or the last run changed a single component. Run `install` with your preset once |
| `DRIFTED` from `verify` | Run `update` to restore the packaged files |
| `WORKSPACE_TRUST_REQUIRED` | Trust the workspace folder in Claude Code |
| `GRAPH_RESTART_REQUIRED` | Close hosts and Graph sessions normally, then update again |
| "Index is stale" or `STALE` | Run `afyx-graph sync`. `CURRENT (0 pending)` then means the index is up to date; `Freshness` stays `STALE` until you commit |
| `Afyx Usage Intelligence requires PowerShell 7` | Install PowerShell 7 and run the command again, `.\install.ps1` in `pwsh`. Nothing was changed |
| `running scripts is disabled on this system` | Write `npx.cmd` instead of `npx`, or run `powershell -ExecutionPolicy Bypass -File .\install.ps1 …` |
| "another process is writing to this index" | Wait for it to finish; do not delete the lock |

More: [Installer troubleshooting](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/INSTALLER_TROUBLESHOOTING.md), [Diagnostics](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/DIAGNOSTICS.md), [Provider configuration](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/AFYX_PROVIDER_CONFIGURATION_POLICY.md).

---

## Mulai cepat (Bahasa Indonesia)

1. Pasang Node.js `>= 22.13.0` dan Git. Di Windows dengan Codex, pasang juga PowerShell 7.
2. Pratinjau tanpa perubahan: `npx afyx-engineering-kit@2.0.0 install --preset recommended --provider codex --dry-run`
3. Pasang: `npx afyx-engineering-kit@2.0.0 install --preset recommended --provider codex --non-interactive`
4. Verifikasi: `npx afyx-engineering-kit@2.0.0 verify --preset recommended --provider codex`, lalu mulai ulang sesi host.
5. Di proyek Anda: `afyx-graph init --yes`, lalu `afyx-graph status`.

Ganti `codex` dengan host Anda, atau pakai `--skip-provider-configuration` bila belum memakai host.

---

## License and policies

Afyx MIT, `Copyright (c) 2026 Afyx`: [LICENSE](LICENSE). See also [SECURITY.md](SECURITY.md), [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md), and [release and provenance notes](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/RELEASE_READINESS.md).
