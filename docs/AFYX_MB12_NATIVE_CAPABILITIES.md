# Native capability integration — MB12

AFYX Context owns documentation selection, observed usage aggregation, engineering
memory and context budgets. Forge owns dependency execution and verification.
Engineering Expert owns skill specification and conflict validation. The existing
Universal Runtime selects these capabilities lazily; it does not create a second
workflow engine. Reference projects were inspected for requirements, without
importing their implementation, prompts, assets or pricing snapshots.

## Runtime boundaries

`invokeHostWorkflow` and `createInstalledAfyxRuntime` accept `trustedCapabilities`
only from host configuration. MCP task JSON cannot supply that configuration.
Task types include `documentation-search`, `usage-analytics`, `github-operation`,
`cli-automation`, `security-audit`, `workflow-execution`, `skill-discovery`,
`skill-refinement` and `skill-composition`. `payload` contains operation data;
`manualSelection` may request an installed capability but cannot enable OFF or
grant permissions. Known-source edits continue to invoke zero optional tools.

Host configuration supplies approved documentation catalogs, observed usage events,
CLI specifications, Forge adapters, and GitHub repository scopes. Documentation
defaults to the project README. Nothing indexes in the background, installs tools
automatically, or reads provider logs for analytics. Unknown usage/cost remains
`null`; token-budget counts are estimates, not observed provider usage.

Memory remains available through the explicit Context API. Recording is explicit,
and `AFYX_CONTEXT_MEMORY=0` or `enabled:false` disables persistence. The store is
bound to its canonical project, sensitive credential patterns are rejected, and
retention is bounded by item/byte limits. Optional TTL defaults to zero to preserve
existing owner notes. Sensitive classification is not a comprehensive PII detector.
Foreign/corrupt stores are preserved and rejected, never silently replaced.

## Native execution and verification

Native Execution compiles trusted declarative catalogs. Tasks select a capability
ID and validated arguments, never a shell command. The default catalog exposes
only the pinned Node version command. Mutations/privileged actions need a trusted
approval callback. Environment, timeout, cancellation and output are bounded.
These controls are not an OS CPU/RAM sandbox or a process-tree isolation guarantee.

Every receipt reports `settlement` separately from the command `status`. A forced
stop (timeout, cancellation, output limit) terminates the observable owned tree:
the POSIX process group, or on Windows the processes linked to the root by parent
PID and creation time, with each identity rechecked before termination, deepest
first, within a fixed bound (`processTree` records observed/terminated/remaining).
Unrelated processes and reused PIDs are never adopted. Because a descendant can
leave that tree (detached, new session, out-of-tree launch), a forced stop is
always `settlement: UNSETTLED`, and the orchestrator blocks later mutating,
dependent or peer-impact requests in that route (`UNSETTLED_PRIOR_EXECUTION`).
Beyond the route, the host process records each unsettled execution per canonical
project root (in memory only, never persisted). Later mutating or privileged native
capabilities for that root are denied with `UNSETTLED_PRIOR_EXECUTION`, even from a
new workflow, until the trusted `authorize` callback returns
`ACKNOWLEDGE_UNSETTLED_PRIOR_EXECUTION` (it sees `unsettledPriorExecutions`); a
blanket `true` does not release it. A host restart also clears the record, but neither
restart nor acknowledgment proves that any descendant has ended. Separate CLI processes
do not share the record. Read-only
capabilities are not gated. Normal exit is `COMPLETED` only after inherited pipes
close and the owned tree is observed empty: the process group on POSIX, or on
Windows the processes still linked to the exited root (observe-only, never
terminated). Survivors give `OWNED_DESCENDANTS_REMAIN`; an unavailable observation
gives `DESCENDANT_OBSERVATION_UNAVAILABLE`. A POSIX descendant that starts its own
session, or a Windows descendant whose intermediate parent already exited, cannot be
observed. Other components' mutations in a later route are outside this record.


Forge read-only independent steps may execute in parallel; mutations are exclusive
within the host process. Cross-process exclusion requires a trusted lock callback.
Checkpoint resume requires trusted verification and matching plan identity.
The historical refiner text matcher is labeled `TEXT_HEURISTIC_ONLY` and never
claims `verifiedComplete`. The versioned completion v2 requires source-bound
evidence validated by the host. Autonomous/campaign A8 gates remain separate.

## GitHub MCP

`scripts/afyx-native-github.mjs --mcp --repositories owner/repo` exposes one
read-only `afyx_github_read` tool. Public requests use fixed GitHub GET endpoints;
`--gh-executable <absolute-path> --project-root <root>` uses an existing native gh
session through the validated execution boundary. No credential store or token
retrieval tool is introduced. Repository scope is launch configuration, not tool
input. Mutations are unsupported. Pagination is explicit and bounded; redirects
requiring another origin fail closed unless handled by a trusted host client.
Redacted file content is marked as modified evidence rather than byte-exact source.

The Universal Host Bridge accepts `--github-repositories owner/repo` and optional
`--github-gh-executable <absolute-path>` with its normal `--authorize` launch policy.
No global provider configuration is changed by discovery.

## Distribution and platform evidence

New Kit Graph manifests use schema 2 for Windows x64, Linux x64, Darwin arm64 and
Darwin x64. Schema 1 remains readable for the published Alpha.7 Windows/Linux pair.
Darwin archives require the same external Node >=22.5 runtime and contain no new
third-party parser/runtime dependency. macOS CI uses native ARM64 and Intel runners
to exercise Full install, verify, Graph MCP, update and uninstall with Bash 3.2.
Support claims require the actual exact-source CI result; mocks are not evidence
of native platform execution. Interactive visual acceptance and fresh IDE-agent
acceptance remain separate from deterministic runtime/MCP tests.

## Reference source reconciliation (.rea_source)

The native capabilities introduced in MB12 were designed through a rigorous clean-room
specification process. Reference architectures in `.rea_source` were inspected strictly
for requirements discovery and protocol boundary patterns, with zero copied implementation,
assets, prompts, or runtime dependencies:

| Capability Domain | Inspected Reference Project | License | Architectural Influence & Clean-Room Derivation |
| :--- | :--- | :--- | :--- |
| **AFYX Context** | `context7-master` | MIT | Documentation catalog scoping, bounded memory, and project README fast-path. Pure TypeScript/Node stdio implementation without external indexing servers. |
| **AFYX Context** | `ccusage-main` | MIT | Bounded passive usage aggregation and token metrics schema. Retains null for unobserved costs; does not scrape provider log directories. |
| **AFYX Forge** | `superpowers-main` | MIT | Structured multi-phase workflows and assistive engineering planning. Autonomous execution remains blocked behind strict A8 gate. |
| **AFYX Forge** | `awesome-claude-code-subagents-main` | MIT | Agent specialization taxonomy and handoff boundaries without vendor-specific subagent primitives. |
| **AFYX Forge** | `AMATERASU-main` | Apache-2.0 / MIT | Checkpoint resume validation and plan identity hashing. Completion v2 demands verified source-bound evidence. |
| **AFYX Native Execution** | `CLI-Anything-main` | MIT | Declarative command catalog compilation. Command execution is validated against pinned executables; no arbitrary shell evaluation. |
| **AFYX Native GitHub** | `github-mcp-server-main` | MIT | Read-only GitHub operations and MCP protocol boundaries. Implements zero mutation, strict pagination, and bounded credential-free public/gh execution. |
| **AFYX Engineering Expert** | `claude-plugins-official-main` | MIT | Standardized skill manifest schemas and provider descriptor interoperability. |
| **AFYX Engineering Expert** | `replica-skill-main` | MIT | Deterministic skill composition and ownership conflict detection without granting execution authority. |

### Clean-room derivation & ownership boundary
1. **Clean-Room Verification**: All AFYX modules (`afyx-universal-runtime.mjs`, `afyx-capability-orchestrator.mjs`, `afyx-host-adapters.mjs`, `afyx-native-github.mjs`, `afyx-native-execution.mjs`, `afyx-security-auditor.mjs`, `afyx-skill-engineering.mjs`) are authored from first principles.
2. **License Compatibility**: All reference projects use permissive licenses (MIT or Apache-2.0). No GPL, AGPL, or restrictive copyleft code exists anywhere in the codebase.
3. **Intellectual Property Integrity**: The codebase maintains 100% AFYX proprietary ownership, tracked by SHA-256 digests in `scripts/native-source-ownership.json`.
4. **Supply Chain Isolation**: No third-party packages or runtime binaries were added from these reference directories.

