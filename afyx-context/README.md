# Afyx Context Engine

### Penggunaan provider lokal

Jalankan `afyx-context usage --provider claude --authorized yes` untuk metadata
pesan Claude Code. Gunakan `--provider-root` untuk mengganti direktori
`$CLAUDE_CONFIG_DIR/projects` atau `~/.claude/projects`. Untuk rekaman Gemini
CLI, pilih `--provider antigravity --format gemini-cli-chat/v1` dan berikan
direktori absolut dengan `--provider-root`. Nilai `sourceProduct` menunjukkan
asal rekaman. Format penyimpanan Antigravity IDE yang belum diverifikasi tetap
`NOT_AVAILABLE`. Setel `AFYX_USAGE_OPT_IN=0` untuk menonaktifkan koleksi.
Pemindaian yang terpotong batas, dibatalkan, atau melewati file (misalnya hard
link) tanpa satu pun event terverifikasi dilaporkan `UNMEASURED` dengan alasan
`INCOMPLETE_COVERAGE`, bukan `NOT_AVAILABLE`; `totals` hanya ada untuk cakupan
lengkap.

Koleksi hanya membaca metadata dengan batas waktu dan ukuran. ID sesi dan
pesan dipseudonimkan. Untuk Claude, input mencakup input tanpa cache dan cache
read saat kedua counter tersedia. Cache write dicatat tersendiri. Rekaman
Gemini CLI mencerminkan counter yang diserialisasi oleh host. Biaya tidak
dihitung. Saat cakupan parsial, event terverifikasi tetap dilaporkan dan total
tidak diterbitkan. Artefak dengan operasi patch atau rewind diabaikan.

**Standalone local context optimization — v2.1.0.**

Afyx Context Engine (ACE) is an Afyx-owned, standalone Node.js component for
conservative context reduction with byte-exact original recovery. It does not
require Afyx Graph, Forge, Engineering Expert, an external proxy, or the Kit installer.

## API

```js
import { AfyxContextEngine } from '@a5zero7/afyx-context';

const engine = new AfyxContextEngine({
  stateDir: 'C:\\owned\\absolute\\ace-state',
  ownerId: 'agent-owner',
  sessionId: 'session-1',
  // Optional bounded coordination controls (defaults: 5000 ms / 25 ms).
  lockTimeoutMs: 5_000,
  lockRetryMs: 25,
});

const result = engine.reduce({
  budgetChars: 16_000,
  segments: [
    { id: 'diagnostic', classification: 'diagnostic', content: 'exact failure text' },
    { id: 'output-1', content: 'repeated tool output' },
    { id: 'output-2', content: 'repeated tool output' },
  ],
});

const original = engine.retrieve(result.items[2].reference);
```

`diagnostic`, `security`, and `source-evidence` segments remain inline. ACE
only replaces normal content when the stable reference is smaller. If the
budget cannot safely represent the complete selection, ACE returns all
original content in `passthrough` mode.

`projection: true` (or `{ focus: [...], maxChars }`) lets a normal segment that
was replaced only for budget carry a bounded readable view. It applies to
positively recognized structures: JSON whose numbers round-trip and whose keys
are unique and not integer-like, uniform delimited tables, `path:line:` search results, and prefixed
log lines. Kept records are unchanged and in order, omitted records are counted,
and the stored original stays retrievable through the reference. Records with
anomaly wording are always shown; if they do not fit, only the reference is
returned. Prose, source, and unrecognized content are never projected.

`deferInitialization: true` moves state creation and ownership checks from the
constructor into the first operation, so one lock covers both. Ownership errors
then surface from that operation.

The state directory must be absolute, empty or already bound to the same
owner, and not itself a symbolic link. References are bound to both owner and
session. A content hash is verified on every retrieval. Original blobs and
session metadata are committed through owned temporary files followed by
`fsync` and rename. A retry can adopt a complete orphan blob left by an
interruption; malformed metadata and corrupt existing blobs fail closed.

Every state read and mutation participates in one local, state-root-wide
exclusive lock. The deliberately coarse scope protects first initialization,
all sessions, and the shared content-addressed store across cooperating local
processes on Windows, Linux, and macOS. Lock acquisition is bounded; contention
reports `LOCK_TIMEOUT`. A lock is recovered only on the same host after the OS
proves that its recorded PID is absent. A present or unverifiable PID—including
a possible reused PID—never authorizes removal. Missing, foreign, or ambiguous
ownership fails closed with `LOCK_RECOVERY_UNSAFE`; lock age alone is never
recovery evidence.

After a verified process interruption, complete content temporaries are adopted
only after SHA-256 validation. Complete uncommitted session metadata is removed
without replacing the last committed session, so references cannot expose an
interrupted write. Unknown files and ambiguous coordination artifacts are not
deleted automatically.

## CLI

After an installation the program is `~/.afyx/context/current/bin/afyx-context`
(`afyx-context.cmd` on Windows). The installer does not add it to `PATH`.

```text
afyx-context reduce --state <absolute-path> --owner <id> --session <id> --input <request.json|-> [--budget <chars>]
afyx-context get --state <absolute-path> --owner <id> --session <id> --reference <ace:v1:...>
```

Build and test without third-party runtime dependencies:

```text
npm ci
npm run build:clean
npm test
npm run test:benchmark
```

## Installation and activation status

ACE is an optional Kit component (`afyx-context`), included in `recommended` and `full` presets (absent from `minimal`). The runtime can operate completely alone,
and a supported provider may discover its on-demand companion skill after an
explicit installation. A healthy installed component being eligible for a task
is **not** the same as ACE executing or reducing output.

Explicit `AFYX_CONTEXT_OPT_IN=0` and user/provider OFF settings must be honored.
Automatic Graph MCP interception is still a separate, default-OFF path; no
universal net-token or cost savings are claimed. See the
[Kit Component Guide](../docs/COMPONENTS.md#afyx-context-engine) and
[installation guide](../docs/INSTALLATION.md#ace-standalone-versus-kit-managed).

## Optional integration

`contracts/integration-v1.schema.json` defines `ace.integration/v1` for Graph,
Engineering Expert, Forge, and Kit consumers. `createOptionalIntegrationAdapter`
catches an unavailable/failed ACE and returns original content, so the consumer
remains independently functional. The Kit can install, update, verify, repair,
and uninstall ACE as a managed explicit component, but ACE is absent from all
implicit presets and installation never enables a consumer integration.

AFYX-293 adds the first real consumer as a separate, default-OFF bridge. It does
not alter Graph's CLI, API, MCP tools, or default responses:

```js
import { createGraphAceConsumer, deriveGraphAceIdentity } from '@a5zero7/afyx-context';

const sourceIdentity = 'git:reviewed-source-sha';
const identity = deriveGraphAceIdentity({
  projectRoot,
  sourceIdentity,
  consumerId: 'local-codex-session',
});
const consumer = createGraphAceConsumer({
  enabled: true,
  stateDir: absoluteOwnedAceState,
  ...identity,
  timeoutMs: 5_000,
});
const output = await consumer.execute({
  executeGraph: (toolName, args) => graphToolHandler.execute(toolName, args),
  toolName: 'afyx_graph_search',
  args: { query: 'target symbol' },
  projectRoot,
  sourceIdentity,
});
```

The bridge runs Graph first and retains its validated result as the authoritative
fallback. ACE runs only after explicit enablement in an owned local Node child
process with a distinct OS PID. Timeout terminates that child and waits for its
exit before returning the exact Graph result; an unconfirmed termination fails
closed instead of reporting completion while mutation may continue. Disabled,
unavailable, malformed, or corrupt ACE also returns the exact Graph result.
`explore`, `files`, `node`, and diagnostic output is protected and bypasses the
ACE worker because it must remain inline byte-for-byte. References are
recoverable only through the same
owner/session; invalid or corrupt recovery fails closed. Callers should use
`deriveGraphAceIdentity` to bind an owner to the canonical project/consumer and a
session to the exact source identity.

Malformed or unavailable optional integration requests return a bounded
fallback. `originalInput` retains the supplied input, and `originalComplete`
states whether `renderedContext` contains its complete render.

The v1 boundary accepts at most 1,024 segments, 1 MiB content and 64 KiB
provenance per segment, 8 MiB aggregate request content, 512-byte segment and
owner/session identities, and 10 MiB CLI input. State/session metadata are
bounded at 64 KiB/16 MiB; a stored blob is bounded at 1 MiB, a session at
100,000 unique contents, and provenance at 256 observations per digest.

Coordination is local and exclusive, not distributed. A process-liveness check
that is unavailable, cross-host, or inconclusive requires operator inspection
instead of automatic lock removal. Stored content remains local plaintext, and
the caller owns filesystem access control and retention policy.

## Filesystem boundary

Indexed workspace navigation uses the physical workspace root and returns
stable workspace-relative paths. Symlinks that escape the authorized root
are refused. See the [component guide](../docs/COMPONENTS.md#afyx-context-engine)
for installation and recovery. Host-level activation remains opt-in.
### Work Ledger workspace binding and actions

Work Ledger verifies the stored project root against the active project's canonical directory before returning or updating state. Valid path aliases that resolve to the same project are supported. Custom ledger directories and legacy filenames still require a verifiable workspace identity. Records bound to another project fail with `LEDGER_FOREIGN_WORKSPACE`. Missing, malformed or unresolved roots fail with `LEDGER_WORKSPACE_UNVERIFIABLE`. A copied or relocated ledger needs an explicit provenance-preserving migration before reuse. A receipt may retain historical digest integrity even when its workspace provenance cannot be established.

For the `afyx-work-ledger` capability in `afyx_workflow`, supply an object payload with a non-empty `ledgerId`.

- Record with `action: "record"` or no action, a `taskObjective`, and the record fields.
- Resume with `action: "resume"` and the ledger ID. The response contains resume state and evidence applicability from one ledger snapshot.
- Check a retry with no action and a `failureCheck` object containing `operation` and `normalizedError`. Optional fingerprint inputs are `sourceDigest`, `envIdentity`, and `retryable`. A legacy `taskObjective` on the check is accepted for compatibility. The check returns the retry decision without writing a ledger or creating a receipt. An identical non-retryable failure returns `ANTI_LOOP_IDENTICAL_FAILURE`.

To record after an allowed check, submit a separate record request.
