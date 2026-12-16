# Product evidence and limits

What AFYX Engineering Kit can show today, and what it cannot. Each row names its
source, comparator, and limit. A claim that is not listed here is not made.

Status: **MEASURED** (reproducible result on the stated scope), **NOT_MET** (measured
and below target), **NOT_TESTED**, **BLOCKED** (cannot run until a dependency exists).

Unless stated otherwise: development build `1.9.0-dev.7`, 2026-12-16, Windows 11,
Ryzen 5 8645HS, Node.js 26.12.1. No model was called. **Bytes are not tokens, and
nothing here is a billed cost.**

| Claim | Comparator | Result | Limit | Status |
|---|---|---|---|---|
| Graph finds the direct callers of a function | Plain text search over the same 301 files | Graph: 17 of 17, none wrong. Text search: 17 of 17 plus 50 files that only mention the name | Generated TypeScript with known answers. Text search is faster (about 0.2 s against 0.8 s) and needs no index. A careful reader also reaches the right answer | MEASURED |
| Graph follows indirect impact | None (text search alone does not follow calls) | 29 of 29 files, depth 4 | Same generated project | MEASURED |
| This build keeps Graph's speed | Graph 2.0.0 and the released 1.2.1, interleaved, 12 rounds | Full index 2,765 ms; 2,745 ms for 2.0.0; 3,056 ms for 1.2.1 | One machine, one project size. The difference to 2.0.0 is within noise | MEASURED |
| Graph progress costs less to display | Graph 2.0.0 | 11,620 bytes of terminal output against 28,433 for 1,500 files; same time and memory | Terminal output, not model input | MEASURED |
| Context shrinks repeated output and recovers it exactly | The unreduced content | 272,667 to 889 bytes; recovered content identical | Best case: one log, three times. A 17-byte text became 306 bytes | MEASURED |
| A simple edit starts no component | The same request with components authorized | 0 components executed | Router decision only. A host may still choose a tool | MEASURED |
| UI Assurance finds known defects | Synthetic labelled set, first run | Rules: 172 found, 0 missed, 0 wrong. Wiring: 97.2% precision, 94.6% recall | The labels were written by the same project. Not evidence of accuracy on real code | MEASURED |
| UI Assurance is accurate on real React code | Independent labels on 89 files and 40 wiring changes | None yet: no independent labels exist, and the tool has not been run on the sample | Target: precision at least 90%, recall at least 85% | BLOCKED |
| Workflow results fit the frozen size limits | 2,500 and 5,500 bytes | Default `full` result without UI findings: 9,066 bytes | Accepted exception: `full` stays the default, and `compact` (2,106 bytes) is opt-in | NOT_MET |
| AFYX makes an agent more correct, faster, or cheaper | Native agent, released version, ablations | No campaign on this build | An earlier partial campaign is in [Benchmarks](BENCHMARKS.md) and is not conclusive | NOT_TESTED |
| It works in a real Claude Code or Codex session | Direct output of the same build | Identical findings, OFF respected, Context returned | One session per host, on commit `1dad157`; see the note below | MEASURED |
| It works in a real Antigravity session | Same | The CLI run stopped on quota, then on a permission denial | Needs an interactive session by the owner | BLOCKED |

**Host note.** Claude Code 2.1.346 and Codex 0.177.3 were tested on commit `1dad157`.
Since then the Host Bridge changed in four places: rendered-page inspection
(`inspectUi`), local trace records, the Windows process check after a native
command, and the routing of cross-repository impact requests that ask for Forge
advice. None was part of that session. Other routing, source rules, envelopes,
and authorization are unchanged.

## Planned live comparison

Not executed. It needs the owner's authorization because it spends model usage.

| Item | Plan |
|---|---|
| Arms | Native agent; released 1.8.0; final candidate; candidate without Graph, without Context, and without Forge |
| Tasks | Local edit, cross-file change, regression diagnosis, large log, Odoo change, UI review. Each has a check that does not use a model |
| Runs | At least 3 per cell, interleaved, fresh copy and session each time, one model version and setting throughout |
| Primary result | Task correct or not, from the check |
| Secondary results | Provider-reported input, output, and cached tokens; tool calls; wall time; components executed, from `trace` |
| Reporting | Failures and exclusions included. Tokens, bytes, estimated cost, and billed cost are reported separately |
| Stop rule | If an arm does not improve correctness, report that, whatever it saves |
