# Product evidence and limits

What AFYX Engineering Kit can show today, and what it cannot. Each row names its
source, comparator, and limit. A claim that is not listed here is not made.

Status: **MEASURED** (reproducible result on the stated scope), **NOT_MET** (measured
and below target), **NOT_TESTED**, **BLOCKED** (cannot run until a dependency exists).

Unless stated otherwise: development build `1.9.0-dev.7`, 2026-12-16, Windows 11,
Ryzen 5 8645HS, Node.js 26.12.1, and no model was called. The model comparison and
the host sessions used the 2.0.0 release candidate. **Bytes are not tokens, and
nothing here is a billed cost.**

| Claim | Comparator | Result | Limit | Status |
|---|---|---|---|---|
| Graph finds the direct callers of a function | Plain text search over the same 301 files | Graph: 17 of 17, none wrong. Text search: 17 of 17 plus 50 files that only mention the name | Generated TypeScript with known answers. Text search is faster (about 0.2 s against 0.8 s) and needs no index. A careful reader also reaches the right answer | MEASURED |
| Graph follows indirect impact | None (text search alone does not follow calls) | 29 of 29 files, depth 4 | Same generated project | MEASURED |
| Graph finds the calls in real Python projects | A separate call finder built on Python's own parser; the earlier 2.0.0 candidate, and 1.8.0 on litellm | Call edges found: litellm 97.7% (before: 13.5%), huggingface_hub 98.7% (28.6%), sympy 96.3% (79.4%), networkx 96.4% (84.6%) | Only calls the parser can prove from imports: module-level functions, called by name or through a module. Method calls, and extra edges that may be wrong, are not scored here. Litellm was used to find the defects; the other three were not | MEASURED |
| This build keeps Graph's speed | Graph 2.0.0 and the released 1.2.1, interleaved, 12 rounds | Full index 2,765 ms; 2,745 ms for 2.0.0; 3,056 ms for 1.2.1 | One machine, one project size. The difference to 2.0.0 is within noise | MEASURED |
| Graph progress costs less to display | Graph 2.0.0 | 11,620 bytes of terminal output against 28,433 for 1,500 files; same time and memory | Terminal output, not model input | MEASURED |
| Context shrinks repeated output and recovers it exactly | The unreduced content | 272,667 to 889 bytes; recovered content identical | Best case: one log, three times. A 17-byte text became 306 bytes | MEASURED |
| Graph links `self.method()` to the right class | The enclosing class, read with Python's own parser; the earlier 2.0.0 candidate | Correct: litellm 99.7% of 4,338 (before: 98.7%), sympy 99.1% of 4,575 (97.5%), networkx 99.5% of 635 (94.3%), huggingface_hub 100% of 324 (99.7%). Linked to a wrong class: 0 (150) | The sample scores only methods that the class defines. Separate constructor resolution is limited to unambiguous local classes constructed without arguments. | MEASURED |
| Graph never links `self.method()` to a class nested in the caller's class | Extraction version 37, same oracle, copies of the installed packages | Linked to a wrong class: 0 (version 37: 66, all in sympy's ANTLR parsers). sympy 4,719 of 4,759 correct (4,653 before), 40 not linked. networkx, huggingface_hub and litellm unchanged; call recall unchanged in all four | 2026-12-19, extraction version 38. Oracle: own-class `self` calls read with Python's own parser | MEASURED |
| Graph `status` answers within 600 ms | 600 ms target (AFYX-425); the previous 2.0.0 candidate `dbd07db`, taken in turns | Median of 12: 268 ms on a clean 1,692-file project (before: 802 ms), 299 ms with four changed files in 1,656 (1,321 ms). Every answer from git is read once and at the same time: five processes in both cases (before: two and eight) | One Windows machine, 2026-12-27, processor at normal speed. Freshness verdicts unchanged. Earlier candidates measured 554 to 649 ms on a clean project | MEASURED |
| The first Graph call of a session waits at most 0.5 s longer than it did when the server opened the index at start | Graph at `acff681`, which opened it at start: 6 to 8 ms after a 6 s pause | Median of 5: direct 221 ms, 237 ms with uncommitted changes; shared daemon 359 and 353 ms. The slowest of the 20 calls took 388 ms. The previous candidate `dbd07db`: 1,542 and 1,813 ms direct, 1,924 and 2,147 ms with the daemon | 1,692 and 1,656 files, one Windows machine, 2026-12-27, processor at normal speed. On a busy machine or a throttled processor the medians still met the target (262 to 419 ms), but 4 of 20 calls through the daemon took 516 to 564 ms. With the slower `git.exe` wrapper of Git for Windows: 380 and 425 ms. Measured again on 2026-12-28 for the current source beside `03f9e93`, 20 calls per condition, on a small project of 86 files: medians 161 to 320 ms, slowest 394 ms, no slower than `03f9e93` by more than 25 ms in any median. An earlier round that day exceeded the limits while the machine was busy and the test was held to one processor core. The answer still waits for a full reconciliation of the index | MEASURED |
| `explore` gives the complete caller list when asked in ordinary words | The previous 2.0.0 candidate `dbd07db` | 232 wordings, English and Indonesian, each for three names: complete list in 694 of 696 (before: 458). Of 336 questions that need more than the list, 333 also got the source (before: 229) | Wordings and labels were written by this project, not by users. Two of the four sets were written after the change; their first run, before any adjustment, gave 153 of 198 complete lists (before: 118) and 135 of 138 with the source (79). No model was called | MEASURED |
| Graph never calls an index FRESH that it cannot prove | Freshness before this change | A tracked submodule gitlink, or an edited `info/exclude` or `config` in an embedded repository: UNKNOWN, and sync scans in full. The older `d769075` writer cannot rewrite the current record. A record without `writer_generation`, as written by the actual pre-fencing g2 runtime `c53a853` on shared external state, is UNKNOWN in Graph and both doctors until a current sync; a full index that is cut off is UNKNOWN, not FRESH | Engine and doctor tests on generated repositories; `c53a853` built from source and run against the current runtime with real overlapping writers (2026-12-20). The pre-fencing runtime can still rewrite the record: this is detection, not prevention. FRESH is git's verdict: on Windows git misses an edit that keeps both size and modification time. `status` reports that edit as pending and `afyx_workflow` does not use the index, but `Freshness` and the doctors still say FRESH. Submodule contents are not indexed (planned for v2.1.0) | MEASURED |
| `afyx-doctor.sh` reads the freshness record regardless of its layout | Line matching that assumed the engine's 2-space JSON | Minified and key-reversed 4-space records get the same verdicts as the engine layout (FRESH, STALE, UNKNOWN, INVALID, embedded cases); malformed JSON is INVALID; without Node.js the Bash doctor reports UNKNOWN | `scripts/tests/test_doctor.py`, Bash and PowerShell, 2026-12-19 | MEASURED |
| `impact` through `afyx_workflow` fits 45,000 bytes (AEO-04, AFYX-426) | 45,000-byte target | 46,975 bytes in the historical AEO-04 measurement | Owner-accepted exception. Other measurements, not comparable with it: the local 40-caller fixture is 41,979 bytes `full` and 9,624 bytes `compact`; fixed session overhead (PC-11) is 9,219 bytes. MCP callers that need smaller results should pass `detail: "compact"` | NOT_MET |
| A simple edit starts no component | The same request with components authorized | 0 components executed | Router decision only. A host may still choose a tool | MEASURED |
| UI Assurance finds known defects | Synthetic labelled set, first run | Rules: 172 found, 0 missed, 0 wrong. Wiring: 97.2% precision, 94.6% recall | The labels were written by the same project. Not evidence of accuracy on real code | MEASURED |
| UI Assurance is accurate on real code | A frozen sample for independent labels: 89 files (19 React, 40 Odoo views, 15 HTML, 15 CSS) and 40 wiring changes (20 React, 20 Odoo) from 24 public repositories | None yet. The sample was frozen on 2026-12-27 and replaces one that contained private code; two people who did not work on AFYX still have to label it, and the tool has not been run on it | Target: precision at least 90%, recall at least 85%. The first person labels everything, the second 18 files and 8 changes | BLOCKED |
| Workflow results fit the frozen size limits | 2,500 and 5,500 bytes | Default `full` result without UI findings: 9,066 bytes | Accepted exception: `full` stays the default, and `compact` (2,106 bytes) is opt-in. A broad impact result is larger: about 51,500 bytes `full` and 12,200 bytes `compact` for 40 callers | NOT_MET |
| Graph works while files have uncommitted changes | The previous 2.0.0 candidate, both installed | Edited and indexed: 40 of 40 callers; the previous candidate did not use Graph. Edited but not indexed: refused, with the command to run | Generated JavaScript project, no model called | MEASURED |
| AFYX adds less fixed text to every session | The previous 2.0.0 candidate | Server instructions, tool list, and skill descriptions: 6,550 bytes against 7,951 with the default authorization. Claude Code also loads the managed `CLAUDE.md` block: 811 bytes, so 7,361 bytes in all. With `AFYX_GRAPH_OPT_IN=0` the Graph server lists no tools and no instructions | Bytes, not tokens. Remeasured on `fa88897` (2026-12-19) from the repository's MCP servers and skills: same 6,550 bytes. Provider token counts were not measured again | MEASURED |
| `compact` Graph results keep every relationship | The `full` JSON of the same query | `callers` and `impact` for a definition with 40 callers: every dependent and every edge kept, none added; `total`, `limit` and `truncated` kept whenever results are cut. 9,720 to 2,218 bytes (`callers`), 25,376 to 5,511 bytes (`impact`) | Generated Python project, commit `fa88897`. Compact drops node ids and edge columns, so it is not the full JSON, and the full JSON is not stored. `compact` lists up to 200 callers and `full` 20. A definition with several overloads is sent as full JSON instead, which can be larger than `full`. Regression tests: `scripts/tests/test_graph_compaction_cli_fixtures.mjs` (recorded CLI output) and `scripts/tests/test_cross_repo_forge_integration.mjs` (built CLI) | MEASURED |
| Installed for one project, AFYX adds nothing to other projects | A global installation, `recommended`, Claude Code 2.1.346 | First request compared with no AFYX: 0 bytes and no server against 3,533 bytes and two servers | Bytes the host sends, read by a local stand-in for the model. Not tokens or cost | MEASURED |
| AFYX adds input tokens to every request, even when unused | Native agent, first request, 24 runs per arm | Reported by the provider: 2,755 more tokens (range 2,750 to 2,757) for the earlier candidate; 2,638 for 1.8.0. Without Graph, 6 runs: 1,306 | Cached input included. Not measured again since the text above became shorter | MEASURED |
| AFYX adds less fixed text to every request | Commit `03f9e93`, Claude Code 2.1.346, `recommended`, an indexed project | First request compared with no AFYX: 3,326 bytes more against 4,193 (21% less). In sessions the provider reported about 1,480 more tokens for `03f9e93`; the same share gives about 1,170, which is an estimate | Bytes, read by a local stand-in for the model, 2026-12-28. Token counts of this build were not measured in a session | MEASURED |
| `explore` names the line of every call | Python's own parser on six packages of the standard library | 710 caller questions: 1,699 of 1,700 lines shown are calls the parser finds, the other one is a call through an alias; 1,699 of 1,703 calls were shown. The caller lists are the same as before | One corpus of 86 files, no model called, 2026-12-28 | MEASURED |
| AFYX makes an agent more correct, faster, or cheaper | Native agent and released 1.8.0 | Correct: 24 of 24 in every arm. The candidate cost 8% more than the native agent and 4% less than 1.8.0; time about equal | Eight small tasks; see [Live comparison](#live-comparison) | NOT_MET |
| It works in real Claude Code, Codex, and Antigravity sessions | Direct output of the same build | Same results in all six requests per host: simple edit, impact, cross-repository advice, UI review, OFF, and repeated log | One passing session per host on Windows | MEASURED |

**Host sessions.** Claude Code 2.1.346, Codex 0.177.3, and Antigravity CLI 1.5.31,
2026-12-16. The AFYX server was registered for the test only, and each host's
configuration was unchanged afterwards. The sessions ran in prepared sample
projects on an earlier 2.0.0 candidate. Tool descriptions, compact Graph results, and
the check for a current index have changed since, and were not repeated in a host.

## Live comparison

**Limit found on 2026-12-17.** These runs used folders under the system temporary
directory, where Claude Code does not load `CLAUDE.md`. The AFYX arms therefore ran
without the managed text that a global installation adds there: about 1.2 KB more per
session, and the only text that suggests AFYX outside the skills and servers.

2026-12-16, Claude Code with `claude-sonnet-5-5` at medium effort, 87 runs. Three
runs per cell, interleaved, with a fresh copy and session each time. Checks did not
use a model. It measured the earlier candidate; the changes above were made because of
its result and have not been compared again.

| Arm, 24 runs each | Correct | API-equivalent cost | Input tokens, cached included | Output tokens | Time |
|---|---:|---:|---:|---:|---:|
| Native agent | 24 | $1.32 | 1,662,492 | 27,500 | 652 s |
| Released 1.8.0, `full` | 24 | $1.50 | 1,748,806 | 26,915 | 609 s |
| 2.0.0 candidate, `full` | 24 | $1.43 | 1,685,108 | 25,082 | 654 s |

Tasks: a local label edit, direct callers across 240 modules, a cross-file change, two
regressions, a 60,000-line log, an Odoo 16 fix, a UI review, and an interrupted rename.

- **For tasks like these, the native agent is the better choice.** It was as correct
  and cost less. The extra input is mainly AFYX's instructions and tool list.
- **The model never called an AFYX tool**, in any of the 63 runs where AFYX was
  installed. So this compares the cost of having AFYX installed. It says nothing about the value
  of Graph, Context, or Forge when they are used, and the runs without one of them
  show no effect.
- **Every task was solved every time.** The set was too easy to show a difference in
  correctness. Larger or unfamiliar projects were not tested.
- Building the index took a further 1.5 to 3 seconds per project.
- A second, smaller screening on 2026-12-25 used the 2.0.0 candidate `42d2d95`, four
  larger open-source projects, and one session per arm and task. Both arms solved the
  same three of four tasks. The model again never called an AFYX tool, and AFYX's
  fixed text added about 1,400 input tokens to the first request. One session per cell
  cannot show a difference in cost.
- Screening of 2026-12 with the 2.0.0 candidates (18 valid sessions) did not show a benefit,
  and the planned 120-session evaluation was stopped. In a separate test of 12 sessions, the
  model chose none of the components other than Graph by itself; every task was solved without them.
  Graph was chosen on one of four tasks. These sessions used earlier builds than the current one.
- Times are noisy, because other work ran on the machine. Cost is the CLI's own
  estimate on a subscription, not a bill.
- The frozen checker misread some UI review answers. All arms were scored again with
  one corrected reader; the answer key did not change.
