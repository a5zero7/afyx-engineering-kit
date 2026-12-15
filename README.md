# AFYX Engineering Kit

**Kit version 1.9.0-dev.5.** The Kit version is `1.9.0-dev.5`. Local-first engineering intelligence, adaptive guidance, and evidence-driven validation for AI coding agents.

> **Individually Reliable. Collectively Solid.**
> **Evidence-Led Guidance. Bounded Scopes. Strict Integrity. Reproducible Acceptance.**
> **Standalone by Design. Integrated by Contract. Activated by Need.**

See [CHANGELOG.md](CHANGELOG.md) for release history, [RELEASE_READINESS.md](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/RELEASE_READINESS.md) for distribution & provenance notes, and [CONTRIBUTING.md](CONTRIBUTING.md) for branch and verification rules.

---

## 1. Identity & Value

AFYX Engineering Kit provides modular engineering controls around AI-assisted software development:

- **Structural repository intelligence** (`Afyx Graph`): verifiable file, symbol, dependency, call-path, and blast-radius evidence.
- **Adaptive engineering planning** (`Afyx Forge`): deterministic task classification, bounded plans, and policy diagnostics (assistive-only).
- **Bounded context optimization** (`Afyx Context Engine`): selective reduction with exact-original recovery, cryptographic Work Ledger, project-scoped Engineering Memory, and lossless CLI compaction.
- **Focused coding & framework skills**: `Afyx Efficient Coding`, `Afyx Odoo Engineering` (Odoo 10–20), opt-in `Afyx Engineering Expert` (Preview), and opt-in `Afyx UI Architect`.
- **Transactional lifecycle**: cross-platform `install`, `verify`, `doctor`, `update`, `uninstall`, `clean`, and `trace` with ownership markers and rollback backups.

---

## 2. Architecture Overview

```mermaid
flowchart LR
  Host["AI Host (Codex / Antigravity / Claude Code / Claude Desktop)"] --> CLI["afyx CLI & Host Bridge"]
  CLI --> Orch["Capability Orchestrator (Intent + Auth + Budget)"]
  Orch --> Graph["Afyx Graph (MCP / CLI)"]
  Orch --> Forge["Afyx Forge Core (Assistive CLI / API)"]
  Orch --> ACE["Afyx Context Engine (ACE + Subcapabilities)"]
  Host --> Skills["Skills (Efficient Coding / Odoo / Opt-in Expert & UI Architect)"]
  Host --> Usage["Afyx Usage Intelligence (Windows Toolset)"]
```

---

## 3. Six Primary Products vs. Eight Registered Components

AFYX distinguishes **6 primary engineering products** from **8 registered installable components** in [`scripts/components.json`](scripts/components.json):

| Component | Classification | Version | Maturity | Default Presets | Entrypoint / Guide |
|---|---|---|---|---|---|---|
| [Graph](afyx-graph/engine/README.md) (`afyx-graph`) | Primary Product (Runtime) | `2.0.0` (dev) | Technical Alpha | `recommended`, `full` | [`afyx-graph/engine/README.md`](afyx-graph/engine/README.md) |
| [Forge](afyx-forge/README.md) (`afyx-forge`) | Primary Product (Runtime) | `0.1.0` | Technical Alpha (Assistive-only) | `recommended`, `full` | [`afyx-forge/README.md`](afyx-forge/README.md) |
| [Context](afyx-context/README.md) (`afyx-context`) | Primary Product (Runtime) | `0.1.0` | Technical Alpha | `recommended`, `full` | [`afyx-context/README.md`](afyx-context/README.md) |
| [Efficient Coding](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/tool-guides/AFYX_EFFICIENT_CODING.md) (`afyx-efficient-coding`) | Primary Product (Skill) | `1.2.2` | Implemented | `minimal`, `recommended`, `full` | [Efficient Coding Guide](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/tool-guides/AFYX_EFFICIENT_CODING.md) |
| [Odoo Engineering](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/tool-guides/AFYX_ODOO_ENGINEERING.md) (`afyx-odoo-engineering`) | Primary Product (Skill) | `1.2.0` | Implemented | `full` (or opt-in) | [Odoo Engineering Guide](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/tool-guides/AFYX_ODOO_ENGINEERING.md) |
| [Engineering Expert](skills/afyx-engineering-expert/README.md) (`afyx-engineering-expert`) | Primary Product (Skill) | `0.1.1` | Opt-in Preview | `full` (or opt-in) | [`skills/afyx-engineering-expert/README.md`](skills/afyx-engineering-expert/README.md) |
| [UI Architect](skills/afyx-ui-architect/SKILL.md) (`afyx-ui-architect`) | Registered Component (Skill) | `0.1.0` | Opt-in | `full` (or opt-in) | [`skills/afyx-ui-architect/SKILL.md`](skills/afyx-ui-architect/SKILL.md) |
| [Usage Intelligence](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/AFYX_USAGE_INTELLIGENCE.md) (`afyx-usage-intelligence`) | Registered Component (Toolset) | `1.0.0` | Optional (Windows) | `recommended`, `full` (Windows) | [Usage Intelligence Guide](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/AFYX_USAGE_INTELLIGENCE.md) |

> **Universal Preset Contract (1 / 5 / 8):**
> - **Minimum (`minimal`, 1):** `afyx-efficient-coding` only.
> - **Recommended (`recommended`, 5):** universal engineering suite (`afyx-efficient-coding`, `afyx-graph`, `afyx-context`, `afyx-forge`, `afyx-usage-intelligence` on Windows) — domain-specific `afyx-odoo-engineering` is not installed by default.
> - **Full (`full`, 8):** all 8 registered components (adds `afyx-engineering-expert`, `afyx-ui-architect`, and `afyx-odoo-engineering`). Installing `full` does **not** grant blanket MCP authorization, automatic workspace trust, or autonomous execution; `afyx-engineering-expert` stays Preview and `afyx-forge` stays assistive-only.
> - **Upgrade Safety:** Upgrading from an older `recommended` installation preserves previously installed `afyx-odoo-engineering` as `EXTRA` (`Repair: NONE`) unless explicitly removed.

---

## 4. Capability Catalog

| Capability | Owning Component | Surface | Purpose & Guide |
|---|---|---|---|
| `afyx-work-ledger` | `afyx-context` | Library / Host Bridge | Cryptographic task ledger and execution receipts ([`afyx-context/README.md`](afyx-context/README.md)) |
| `afyx-memory` | `afyx-context` | Library / Host Bridge | Project-scoped engineering notes & verified promotion ([`afyx-context/README.md`](afyx-context/README.md)) |
| `afyx-massive-context` | `afyx-context` | Library / Host Bridge | Bounded streaming slice extraction ([`afyx-context/README.md`](afyx-context/README.md)) |
| `afyx-cli-compactor` | `afyx-context` | Library / Host Bridge | Lossless CLI compaction with private recovery spills ([`afyx-context/README.md`](afyx-context/README.md)) |
| `afyx-impact-simulator` | `afyx-context` | Library / Host Bridge | Deterministic change blast-radius simulation ([Cross-Repo Impact Guide](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/tool-guides/AFYX_CROSS_REPO_CONTRACT_IMPACT.md)) |
| `afyx-db-inspector` | `afyx-context` | Library / Host Bridge | Read-only contained SQLite schema/data inspection ([`afyx-context/README.md`](afyx-context/README.md)) |
| `afyx-env-preflight` | `afyx-context` | Library / Host Bridge | Host/workspace prerequisite preflight ([`afyx-context/README.md`](afyx-context/README.md)) |
| `afyx-migration-planner` | `afyx-forge` | Library / CLI / Bridge | Multi-tier migration and rollback planning ([`afyx-forge/README.md`](afyx-forge/README.md)) |
| `afyx-api-contract-validator` | `afyx-forge` | Library / CLI / Bridge | OpenAPI / GraphQL / Protobuf contract validation ([`afyx-forge/README.md`](afyx-forge/README.md)) |
| Capability Orchestrator & Host Bridge | Kit Core | `scripts/` | Intent routing, budget enforcement, host adapters ([Universal Interop](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/AFYX_UNIVERSAL_COMPONENT_INTEROPERABILITY.md)) |
| Browser / Document / Credential / Skill | Kit Core | Host Bridge | Opt-in native adapters ([Native Capabilities](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/AFYX_MB12_NATIVE_CAPABILITIES.md)) |

> **CLI vs. Library Note:** `afyx` CLI commands are `install`, `verify`, `doctor`, `update`, `uninstall`, `clean`, and `trace`. Capabilities such as `afyx-work-ledger` are library / Host Bridge APIs, not CLI subcommands.

---

## 5. Support, Maturity & Authorization Matrix

| Area | Status & Boundaries |
|---|---|
| **Platforms** | Windows x64, Linux x64, macOS ARM64, macOS Intel (external macOS pilot pending). `afyx-usage-intelligence` is Windows-only. |
| **Providers** | `codex` (CLI/IDE), `antigravity` (CLI/IDE), `claude` (CLI / extension-only / workspace trust), `claude-desktop` (skills/MCP). |
| **Forge Autonomy** | Assistive planning only; autonomous campaign execution (`A8`) remains blocked by contract. |
| **Expert Skill** | Opt-in Preview (`0.1.1`); comparative acceptance pending. |
| **Native Telemetry** | Codex local telemetry supported; Antigravity native telemetry is `NOT_AVAILABLE` (never fabricated). |
| **Explicit OFF** | `AFYX_CONTEXT_OPT_IN=0`, `AFYX_GRAPH_OPT_IN=0`, `AFYX_FORGE_OPT_IN=0`, `AFYX_CONTEXT_MEMORY=0` disable components cleanly. |
| **Context execution** | In-process by default; `AFYX_CONTEXT_EXECUTION=subprocess` runs each reduction in its own CLI process. |
| **Workflow envelope** | `afyx_workflow` returns the complete envelope by default. `detail: "compact"`, CLI `--detail compact`, or host-wide `AFYX_WORKFLOW_DETAIL=compact` lists only involved components with counts; results stay complete. |

---

## 6. Prerequisites

- **Node.js >= 22.5.0** (required for `afyx-graph`, `afyx-context`, `afyx-forge`, and the npm CLI).
- **Git** (for source checkout and `update` fast-forward checks).
- **Supported AI Host** (Codex, Antigravity, Claude Code, or Claude Desktop) — optional if running `--skip-provider-configuration`.

---

## 7. Quickstart & Lifecycle Commands

> **Distribution Distinction:** Installing via `npm` (`npx afyx-engineering-kit ...`) uses the published npm tarball (`bin/`, `scripts/`, `skills/`, `afyx-context/`, `afyx-forge/`, `afyx-graph/` archives, `tools/`, root `.ps1`/`.sh`). Repository-only `docs/` and `evals/` live in the GitHub source checkout.

### Install via npm (Recommended)

```bash
npx afyx-engineering-kit@1.8.0 install --preset recommended --provider codex --non-interactive
npx afyx-engineering-kit@1.8.0 verify --preset recommended --provider codex
npx afyx-engineering-kit@1.8.0 doctor
```

### Lifecycle Commands

| Command | Purpose |
|---|---|
| `install` | Install selected preset/components and merge AFYX-owned provider entries |
| `verify` | Verify installed digests, runtime integrity, and provider MCP/skill state |
| `doctor` | Read-only environment and prerequisite diagnostics |
| `update` | Update installed components to the version bundled in the running package, with backup rollback (`npx afyx-engineering-kit@<version> update`; no network self-update) |
| `uninstall` | Remove AFYX-owned entries/components while preserving user config |
| `clean` | Remove inactive, verified AFYX temporary artifacts |
| `trace` | Inspect local invocation traces (`trace summary`) |

### Uninstall

```bash
npx afyx-engineering-kit@1.8.0 uninstall --non-interactive
npm uninstall -g afyx-engineering-kit
```

### Quickstart Bahasa Indonesia

1. Pasang Node.js `>= 22.5.0` dan Git.
2. Jalankan pratinjau aman: `npx afyx-engineering-kit@1.8.0 install --preset recommended --provider codex --dry-run`
3. Pasang & verifikasi: `npx afyx-engineering-kit@1.8.0 install --preset recommended --provider codex --non-interactive` lalu `npx afyx-engineering-kit@1.8.0 verify --preset recommended --provider codex`.
4. Cek kesiapan host kapan saja dengan `npx afyx-engineering-kit@1.8.0 doctor`.

---

## 8. Presets & Component Selection

- `minimal` (**Minimum**, 1): `afyx-efficient-coding`
- `recommended` (**Recommended**, 5): `afyx-efficient-coding`, `afyx-graph`, `afyx-context`, `afyx-forge`, and `afyx-usage-intelligence` (Windows-only; reported `NOT_APPLICABLE` on Linux/macOS)
- `full` (**Full**, 8): all 8 registered components (`minimal` + `recommended` + `afyx-engineering-expert`, `afyx-ui-architect`, and `afyx-odoo-engineering`)
- `custom`: explicit selection via `--custom-component <id>` (e.g., adding `afyx-odoo-engineering` or `afyx-ui-architect` to a universal setup)

---

## 9. Provider-Specific Setup

- **Codex (`--provider codex`)**: Global MCP in `~/.codex/config.toml` and skills in `~/.agents/skills/`.
- **Antigravity (`--provider antigravity`)**: Global MCP & user-scoped skills configuration (CLI/IDE; see Provider Configuration Policy for exact paths).
- **Claude Code (`--provider claude`)**: Global (`~/.claude.json`) or workspace (`.mcp.json` with `--provider-scope workspace` and optional `--portable-workspace`), plus skills in `~/.claude/skills/`. If a workspace folder is untrusted in extension-only mode, `verify` reports `CONFIGURED_ACTION_REQUIRED` (`WORKSPACE_TRUST_REQUIRED`) instead of false disconnection.
- **Claude Desktop (`--provider claude-desktop`)**: Global MCP & skills integration.

See [Provider Configuration Policy](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/AFYX_PROVIDER_CONFIGURATION_POLICY.md) for ownership and merge guarantees.

---

## 10. First Useful Workflows

- **Known-file edit:** Uses direct source reads (`rg` / `read_file`) with zero optional runtime overhead.
- **Change blast-radius:** Query `afyx-graph` MCP or `afyx-impact-simulator` for callers, symbols, and affected tests.
- **Substantial task planning:** Run `afyx-forge` for deterministic classification and bounded multi-step plans.
- **Large terminal output:** Use `afyx-cli-compactor` to preserve failures/diagnostics while spilling raw logs safely.
- **Cross-disciplinary review:** Opt into `afyx-engineering-expert` for structured multi-specialist reviews.

---

## 11. Security, Privacy & Non-Goals

- **Zero external runtime dependencies** in the Kit package; Afyx MIT license with zero third-party notices.
- **Path containment & symlink/hardlink rejection** across Work Ledger, Memory, Massive Context, DB Inspector, and skill installers.
- **No automatic transcript ingestion** into Engineering Memory; verified promotions require trusted verifier + Work Ledger receipt binding.
- **Non-goals:** No blanket host permissions, no silent trust elevation, no fabricated telemetry or universal token-saving guarantees.

---

## 12. Measured Performance Boundaries

Benchmark methodology and measured receipts (including `afyx-context` CLI compaction, monorepo slice retrieval, and Graph indexing) are documented in [BENCHMARKS.md](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/BENCHMARKS.md). Results apply only to the documented fixtures and workloads — never generalized as universal speedups.

---

## 13. Troubleshooting

- Run `afyx-engineering-kit doctor` (or `./verify.ps1` / `./verify.sh`) to inspect prerequisites and drift.
- If `verify` reports `DRIFTED` on a skill (`stale AFYX skill projection differs from package manifest`), run `update` to re-project the current package payload.
- If Claude Code reports `WORKSPACE_TRUST_REQUIRED`, approve the workspace folder in Claude Code / IDE.
- Consult [Installer Troubleshooting](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/INSTALLER_TROUBLESHOOTING.md) and [Diagnostics](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/DIAGNOSTICS.md).

---

## 14. Changelog & Release Provenance

- **Changelog:** [CHANGELOG.md](CHANGELOG.md)
- **Release & Provenance:** [RELEASE_READINESS.md](https://github.com/a5zero7/afyx-engineering-kit/blob/main/docs/RELEASE_READINESS.md) — `v1.6.0` verified with Sigstore transparency log & SLSA v1 provenance.

---

## 15. Contributing & License

- **Contributing:** [CONTRIBUTING.md](CONTRIBUTING.md)
- **Security Policy:** [SECURITY.md](SECURITY.md)
- **Code of Conduct:** [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md)
- **License:** [LICENSE](LICENSE) — Afyx MIT (`Copyright (c) 2026 Afyx`)
