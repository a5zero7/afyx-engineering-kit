# First use

Four short tasks that show when AFYX helps, when it stays out of the way, and how
to check that a component really ran. Install first: [Installation](INSTALLATION.md).

Commands and output below were run on 2026-12-16 against build
`1.9.0-dev.7`, the last development build before 2.0.0, installed with the `full`
preset in an isolated Windows profile.
Output is shortened. Two parts need version 2.0.0 or newer: UI Assurance (task 3)
and workflow records in `trace`. Examples use Bash syntax. In PowerShell, write
`$HOME` for `~`, join lines that end in `\`, and start a program that is given by
its path like this:
`& "$HOME/.afyx/context/current/bin/afyx-context.cmd" reduce …`.
In Windows PowerShell 5.1, write a file with
`'…' | Set-Content -Encoding utf8 task.json` instead of `echo '…' > task.json`.
In Git Bash on Windows, write `afyx-graph.cmd` for `afyx-graph`.

## Know what state a component is in

| State | Question it answers | How to check |
|---|---|---|
| **Installed** | Are the files in place and intact? | `npx afyx-engineering-kit verify --preset <preset>` |
| **Available** | Has the host discovered it, and is it healthy? | Your host's MCP and skill list, after a restart |
| **Authorized** | May it run here? | The host's permission prompt and its `afyx_workflow` entry |
| **Selected** | Did the router pick it for this task? | `requests` in the workflow result |
| **Executed** | Did it run and return something? | `results[].executionStatus` is `EXECUTED`, or a line in `trace` |

Only **Executed** is evidence of use. An agent saying "I used Graph" is not.

## 1. A simple edit: AFYX stays out

Ask your agent: *"Rename the label on line 5 of `ui/Checkout.tsx` to Confirm."*

The file is known and the change is local, so the agent should just edit it. If
the task does reach the router, it answers without starting anything:

```json
{ "status": "READY", "executionStatus": "DIRECT_SOURCE", "directSourceFastPath": true }
```

This is the intended result, not a failure. On small tasks a tool call costs more
than it saves.

## 2. A cross-file question: Graph

Build the index once per project, then ask.

```bash
cd your-project
afyx-graph init --yes
afyx-graph status
```

Look for `Extraction: COMPLETE` and `CURRENT (0 pending)`: the index is then up to
date. `Freshness` says `FRESH` only while every change is committed. Then:

```bash
afyx-graph callers createOrder
afyx-graph affected src/orders.ts
```

```text
Callers of "createOrder" (2):
function createOrder (typescript) — src/orders.ts:1
function    checkout
  src/checkout.ts:2
function    importRow
  src/import-job.ts:2

Affected test files (1):
  test/orders.test.ts
```

Or ask your agent: *"Use Afyx Graph to list what calls `createOrder` and which
tests cover it. Give file and line."* Open one of the lines to check the answer.

- `callers` lists functions. A call inside an anonymous test callback has no
  function name, so use `affected` to find tests.
- After editing, run `afyx-graph sync` if `status` shows pending files. You do not need
  to commit first; `Freshness` then stays `STALE`, but `0 pending` is what counts.
- Graph reads source. It cannot see runtime dispatch or database state.

**Large output** is Context's job. Pass the repeated or oversized text through it
and keep the original recoverable. The installer puts its launcher in
`~/.afyx/context/current/bin`, which it does not add to `PATH`:

```bash
~/.afyx/context/current/bin/afyx-context reduce --state /absolute/state --owner me --session s1 --input request.json --budget 8000
~/.afyx/context/current/bin/afyx-context get --state /absolute/state --owner me --session s1 --reference 'ace:v1:…'
```

A 57,514-byte request holding the same 800-line log twice came back as 1,246
bytes. The line marked `diagnostic` stayed in full, and `get` returned the exact
original. Do not use it on short or unique text: there the references are larger
than the content.

## 3. A UI review: UI Assurance

The default registration authorizes Graph and Context only, so a UI review is
skipped until you allow it. To try it once without changing any registration, run
the installed Host Bridge yourself. It is present when a provider was configured.

```bash
echo '{"taskType":"ui-review","payload":{"paths":["ui/Checkout.tsx"]}}' > task.json
node ~/.afyx/host-bridge/current/afyx-host-bridge.mjs --install-root ~/.afyx \
  --provider claude --authorize afyx-security-auditor --detail compact --task-file task.json
```

For a form with an unlabelled input and a clickable `<div>`, it reported:

| Rule | Severity | Where |
|---|---|---|
| `UI-LABEL-01` Form control has no programmatic label | HIGH | `ui/Checkout.tsx:4` |
| `UI-KEY-01` Click handler on a non-interactive element | HIGH | `ui/Checkout.tsx:5` |

- Every row is a `CANDIDATE`. Read the line before you change it.
- An overall `DEGRADED` here means that the UI Architect skill was not found for
  that provider. The check itself ran: look at `results[].executionStatus`.
- `coverage.status: INCOMPLETE` means that some files were not reviewed.
- Rendered pages are checked separately, with an authorized browser session. See
  [UI Assurance](AFYX_UI_ASSURANCE.md).

## 4. An Odoo task: one version, exact counts

Requires `afyx-odoo-engineering` (`full`, or `--custom-component afyx-odoo-engineering`).
Ask: *"This is an Odoo module. State the Odoo version and your evidence, then list
every class that inherits `sale.order`."*

The version should come from your repository, for example `'version': '17.0.1.0.0'`
in `__manifest__.py`. Check the list with an exact inventory:

```bash
afyx-graph inventory _inherit sale.order
```

```text
Status: COMPLETE FOR SUPPORTED LITERAL DECLARATIONS IN THE INDEXED SCOPE
Matches: 1 declarations; 1 files; 1 modules
- SaleOrder — sale_note/models/sale.py:4 — module sale_note — values sale.order
```

A class inheriting `sale.order.line` is correctly left out. This is source
evidence, not the Odoo runtime registry: test the module on your Odoo version.

## Check what actually ran

Tracing is off by default and stays on your machine. Set `AFYX_TRACE_ENABLED=1` in
the environment that starts your host, run a task, then:

```bash
npx afyx-engineering-kit trace --limit 5
```

```text
AFYX trace (OK): 3 record(s)
2026-12-16T06:35:28.537Z  afyx-runtime  workflow  success  2426 ms
2026-12-16T06:35:28.552Z  afyx-graph  repository-graph-evidence  success  901 ms
2026-12-16T06:35:28.770Z  afyx-runtime  workflow  unavailable  24 ms
```

The last line is the same request with `AFYX_GRAPH_OPT_IN=0`: Graph did not run.

## Turn off, update, go back, remove

| Goal | Do this |
|---|---|
| Turn one component off | Set its switch for the host, for example `AFYX_GRAPH_OPT_IN=0`. All switches are in [Components](COMPONENTS.md#component-attributes) |
| Update | `npx afyx-engineering-kit@<version> update` |
| Return to an older version | Run that version's package with `update --allow-downgrade` |
| See what removal would do | `npx afyx-engineering-kit uninstall --dry-run` |
| Remove AFYX's programs, skills, host entries, and backups | `npx afyx-engineering-kit uninstall --all --purge-backups --non-interactive`. Context state, trace records, and usage logs stay in `~/.afyx` and `~/.codex/tools` |
| Remove one project's index | `afyx-graph uninit` in that project |

Something wrong? Run `npx afyx-engineering-kit doctor` first, then see
[Troubleshooting](INSTALLER_TROUBLESHOOTING.md).
