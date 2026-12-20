#!/usr/bin/env bash
set -euo pipefail

# Afyx Engineering Doctor (Linux/macOS, Bash 3.2+). Read-only: reports component
# health from the shared contract (scripts/components.json), the environment,
# and the current project. It never installs, repairs, or writes anything, and
# it never opens the Afyx Graph database.

script_dir="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
project_path="$PWD"

usage() { printf '%s\n' 'Usage: scripts/afyx-doctor.sh [--skills-root PATH] [--project PATH]'; }
while (($#)); do
  case "$1" in
    --skills-root) skills_root="$2"; shift 2 ;;
    --project) project_path="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
done

# shellcheck source=scripts/lib/afyx-components.sh
. "$script_dir/lib/afyx-components.sh"

failures=0
warnings=0
line() {
  local state="$1" name="$2" detail="${3:-}"
  [[ "$state" == FAIL ]] && failures=$((failures + 1))
  [[ "$state" == WARN ]] && warnings=$((warnings + 1))
  if [[ -n "$detail" ]]; then printf '[%s] %s — %s\n' "$state" "$name" "$detail"; else printf '[%s] %s\n' "$state" "$name"; fi
  return 0
}
tool_version() { command -v "$1" >/dev/null 2>&1 || return 1; "$@" 2>/dev/null | head -n 1 || true; }

# SHA-256 of a file, or "-" when it is absent (the engine's gitPolicyFingerprint).
afyx_sha256() {
  [[ -f "$1" ]] || { printf '%s' '-'; return 0; }
  local digest
  if command -v sha256sum >/dev/null 2>&1; then digest="$(sha256sum < "$1")" || return 1
  elif command -v shasum >/dev/null 2>&1; then digest="$(shasum -a 256 < "$1")" || return 1
  elif command -v openssl >/dev/null 2>&1; then digest="$(openssl dgst -sha256 -r < "$1")" || return 1
  else return 1
  fi
  printf '%s' "${digest%% *}"
}

# "<sha256 info/exclude>:<sha256 config>" of the repository at $1.
afyx_git_policy() {
  local repo="$1" git_dir common exclude config
  if [[ -f "$repo/.git" ]]; then
    git_dir="$(sed -n 's/^gitdir:[[:space:]]*//p' "$repo/.git" | head -n 1 | tr -d '\r')"
    [[ -n "$git_dir" ]] || return 1
    case "$git_dir" in /*|[A-Za-z]:*) ;; *) git_dir="$repo/$git_dir" ;; esac
  else
    git_dir="$repo/.git"
  fi
  common="$git_dir"
  if [[ -f "$git_dir/commondir" ]]; then
    common="$(tr -d '\r\n' < "$git_dir/commondir")"
    case "$common" in /*|[A-Za-z]:*) ;; *) common="$git_dir/$common" ;; esac
  fi
  exclude="$(afyx_sha256 "$common/info/exclude")" || return 1
  config="$(afyx_sha256 "$common/config")" || return 1
  printf '%s:%s' "$exclude" "$config"
}

# Reads freshness.json ($1) as JSON and prints NUL-terminated key/value pairs:
# a "verdict" ("STATE:detail") when the file itself decides, otherwise head,
# clean, gitlinks, heads, policy and one "entry" ("<prefix>\t<head>\t<policy>")
# per embedded repository. The rules match src/freshness.ts and afyx-doctor.ps1.
AFYX_FRESHNESS_READER='
const fs = require("fs"), path = require("path");
const out = (k, v) => process.stdout.write(k + "\0" + v + "\0");
let raw, m;
try { raw = fs.readFileSync(process.argv[1], "utf8"); } catch { out("verdict", "UNKNOWN:freshness.json cannot be read here; run \"afyx-graph status\""); process.exit(0); }
try { m = JSON.parse(raw); } catch { out("verdict", "INVALID:freshness.json is not valid JSON"); process.exit(0); }
if (!m || typeof m !== "object" || Array.isArray(m) || !("schema_version" in m)) { out("verdict", "INVALID:freshness.json is not valid"); process.exit(0); }
if (!("writer_generation" in m)) { out("verdict", "UNKNOWN:index metadata predates writer generations; run \"afyx-graph sync\" with a current release"); process.exit(0); }
if (typeof m.writer_generation !== "string") { out("verdict", "INVALID:freshness.json has an invalid writer_generation"); process.exit(0); }
if (m.writer_generation !== "g2") { out("verdict", "UNKNOWN:index metadata belongs to an incompatible generation; run \"afyx-graph sync\" with a current release"); process.exit(0); }
out("head", typeof m.git_head === "string" ? m.git_head : "");
out("clean", m.tracked_clean === true ? "true" : "false");
out("gitlinks", typeof m.gitlinks !== "number" ? "none" : m.gitlinks > 0 ? "some" : "zero");
const heads = m.embedded_git_heads, policy = m.embedded_git_policy;
const safe = (k) => k.endsWith("/") && !k.startsWith("/") && !path.isAbsolute(k) && !k.split("/").includes("..") && !/[\t\r\n]/.test(k);
if (heads === undefined || heads === null) { out("heads", "none"); process.exit(0); }
if (typeof heads !== "object" || Array.isArray(heads) || Object.entries(heads).some(([k, v]) => typeof v !== "string" || !safe(k))) { out("heads", "malformed"); process.exit(0); }
out("heads", "recorded");
out("policy", policy && typeof policy === "object" && !Array.isArray(policy) ? "recorded" : "none");
for (const [k, v] of Object.entries(heads)) {
  const want = policy && typeof policy === "object" && typeof policy[k] === "string" ? policy[k] : "";
  out("entry", k + "\t" + v + "\t" + want);
}
'

# ---- Freshness: cheap local evidence only (never opens the database) -------------------
# .afyx-graph/freshness.json is written by Afyx Graph after each index/sync:
#   { "schema_version": 1, "indexed_at": ISO-8601, "git_head": "<sha>"|null, "tracked_clean": true|false|null,
#     "embedded_git_heads": { "<embedded-root>/": "<sha>"|"" } | null,
#     "embedded_git_policy": { "<embedded-root>/": "<sha256 info/exclude|->:<sha256 config|->" } | null,
#     "gitlinks": <count>|null }
# The same rules as src/freshness.ts in the engine.
graph_freshness() {
  local root="$1" base_name="${AFYX_GRAPH_DIR:-.afyx-graph}" base_dir gen_dir state_dir db meta head
  base_dir="$1/$base_name"
  gen_dir="$1/$base_name-g2"
  if [[ -L "$gen_dir" ]]; then FRESH_STATE=INVALID; FRESH_DETAIL='g2 state directory is a symlink'; return 0; fi
  if [[ -f "$gen_dir/afyx-graph.db" || ! -f "$base_dir/afyx-graph.db" ]]; then
    state_dir="$gen_dir"
  else
    state_dir="$base_dir"
  fi
  if [[ -L "$state_dir" ]]; then FRESH_STATE=INVALID; FRESH_DETAIL='state directory is a symlink'; return 0; fi
  db="$state_dir/afyx-graph.db"; meta="$state_dir/freshness.json"
  if [[ ! -f "$db" ]]; then FRESH_STATE=MISSING; FRESH_DETAIL='no index in this project; run "afyx-graph init"'; return 0; fi
  if [[ "$(LC_ALL=C head -c 15 "$db" 2>/dev/null || true)" != 'SQLite format 3' ]]; then FRESH_STATE=INVALID; FRESH_DETAIL='database is not a SQLite file'; return 0; fi
  if [[ ! -f "$meta" ]]; then FRESH_STATE=UNKNOWN; FRESH_DETAIL='index metadata not recorded yet; run "afyx-graph sync" with a current release'; return 0; fi
  # The sidecar is parsed as JSON, never matched line by line: its layout
  # (indentation, key order, one line or many) is not part of the contract.
  local node_cmd key val sidecar_verdict='' recorded_head='' recorded_clean='' gitlinks='' heads='' policy='' entries=()
  node_cmd="$(command -v node || command -v node.exe || true)"
  if [[ -z "$node_cmd" ]]; then FRESH_STATE=UNKNOWN; FRESH_DETAIL='freshness.json cannot be read here without Node.js; run "afyx-graph status"'; return 0; fi
  while IFS= read -r -d '' key && IFS= read -r -d '' val; do
    case "$key" in
      verdict) sidecar_verdict="$val" ;;
      head) recorded_head="$val" ;;
      clean) recorded_clean="$val" ;;
      gitlinks) gitlinks="$val" ;;
      heads) heads="$val" ;;
      policy) policy="$val" ;;
      entry) entries+=("$val") ;;
    esac
  done < <("$node_cmd" -e "$AFYX_FRESHNESS_READER" "$meta" 2>/dev/null || true)
  if [[ -n "$sidecar_verdict" ]]; then FRESH_STATE="${sidecar_verdict%%:*}"; FRESH_DETAIL="${sidecar_verdict#*:}"; return 0; fi
  # No verdict and no embedded state: the reader did not finish. Fail closed.
  if [[ -z "$heads" ]]; then FRESH_STATE=UNKNOWN; FRESH_DETAIL='freshness.json cannot be read here; run "afyx-graph status"'; return 0; fi
  if ! command -v git >/dev/null 2>&1 || [[ ! -e "$root/.git" ]]; then FRESH_STATE=UNKNOWN; FRESH_DETAIL='not a git working tree; freshness cannot be proven cheaply'; return 0; fi
  if [[ -z "$recorded_head" ]]; then FRESH_STATE=UNKNOWN; FRESH_DETAIL='index metadata has no git head'; return 0; fi
  head="$(git -C "$root" rev-parse HEAD 2>/dev/null || true)"
  if [[ "$head" != "$recorded_head" ]]; then FRESH_STATE=STALE; FRESH_DETAIL='git HEAD changed since the last index'; return 0; fi
  if [[ -n "$(git -C "$root" status --porcelain --untracked-files=no 2>/dev/null || true)" ]]; then FRESH_STATE=STALE; FRESH_DETAIL='tracked files changed since the last index'; return 0; fi
  if [[ "$recorded_clean" != true ]]; then FRESH_STATE=STALE; FRESH_DETAIL='the index was built while tracked files had uncommitted changes'; return 0; fi
  # Tracked submodule gitlinks (AFYX-427): the index does not prove their contents.
  if [[ "$gitlinks" == none ]]; then
    FRESH_STATE=UNKNOWN; FRESH_DETAIL='submodule gitlink state not recorded; run "afyx-graph sync" with a current release'; return 0
  fi
  if [[ "$gitlinks" != zero ]]; then
    FRESH_STATE=UNKNOWN; FRESH_DETAIL='the repository tracks submodule gitlinks; their contents are not proven fresh'; return 0
  fi
  # Embedded repositories inside the project (AFYX-427): each recorded one must
  # still be at its indexed commit with a clean tracked tree and the same
  # info/exclude and config.
  if [[ "$heads" == none ]]; then
    FRESH_STATE=UNKNOWN; FRESH_DETAIL='embedded repository state not recorded; run "afyx-graph sync" with a current release'; return 0
  fi
  if [[ "$heads" != recorded ]]; then FRESH_STATE=INVALID; FRESH_DETAIL='freshness.json has malformed embedded repository state'; return 0; fi
  if (( ${#entries[@]} > 0 )) && [[ "$policy" != recorded ]]; then
    FRESH_STATE=UNKNOWN; FRESH_DETAIL='embedded repository ignore policy not recorded; run "afyx-graph sync" with a current release'; return 0
  fi
  local entry prefix want repo_head repo_status policy_want policy_now
  for entry in "${entries[@]}"; do
    # "<prefix>\t<recorded head>\t<recorded policy>"; the reader rejects a tab in a prefix.
    prefix="${entry%%$'\t'*}"; entry="${entry#*$'\t'}"
    want="${entry%%$'\t'*}"; policy_want="${entry#*$'\t'}"
    if [[ ! -e "$root/$prefix.git" ]]; then FRESH_STATE=STALE; FRESH_DETAIL="embedded repository $prefix was removed or moved since the last index"; return 0; fi
    repo_head="$(git -C "$root/$prefix" rev-parse --verify -q HEAD 2>/dev/null || true)"
    if [[ "$repo_head" != "$want" ]]; then FRESH_STATE=STALE; FRESH_DETAIL="git HEAD of embedded repository $prefix changed since the last index"; return 0; fi
    if ! repo_status="$(git -C "$root/$prefix" status --porcelain --untracked-files=no 2>/dev/null)"; then
      FRESH_STATE=UNKNOWN; FRESH_DETAIL="git could not report the working tree state of $prefix"; return 0
    fi
    if [[ -n "$repo_status" ]]; then FRESH_STATE=STALE; FRESH_DETAIL="tracked files in embedded repository $prefix changed since the last index"; return 0; fi
    if ! policy_now="$(afyx_git_policy "$root/$prefix")"; then
      FRESH_STATE=UNKNOWN; FRESH_DETAIL="ignore policy of embedded repository $prefix cannot be read here; run \"afyx-graph status\""; return 0
    fi
    if [[ "$policy_now" != "$policy_want" ]]; then
      FRESH_STATE=UNKNOWN; FRESH_DETAIL="info/exclude or config of embedded repository $prefix changed since the last index"; return 0
    fi
  done
  FRESH_STATE=FRESH; FRESH_DETAIL='matches git HEAD with a clean tracked tree'
}

printf 'Afyx Engineering Doctor\n'

printf '\nCORE\n'
id=afyx-efficient-coding
afyx_component_evaluate "$id"
name="$(afyx_component_field "$id" name)"
if [[ "$AFYX_STATE" == HEALTHY ]]; then line OK "$name" "$AFYX_VERSION"; else line FAIL "$name" "$AFYX_STATE: $AFYX_DETAIL"; fi

printf '\nOPTIONAL\n'
afyx_component_evaluate afyx-engineering-expert
case "$AFYX_STATE" in
  HEALTHY) line OK 'Afyx Engineering Expert' "$AFYX_VERSION" ;;
  'NOT INSTALLED') line INFO 'Afyx Engineering Expert' 'not installed (optional)' ;;
  *) line WARN 'Afyx Engineering Expert' "$AFYX_STATE: $AFYX_DETAIL" ;;
esac
afyx_component_evaluate afyx-ui-architect
case "$AFYX_STATE" in
  HEALTHY) line OK 'Afyx UI Architect' "$AFYX_VERSION" ;;
  'NOT INSTALLED') line INFO 'Afyx UI Architect' 'not installed (optional)' ;;
  *) line WARN 'Afyx UI Architect' "$AFYX_STATE: $AFYX_DETAIL" ;;
esac
afyx_component_evaluate afyx-graph
case "$AFYX_STATE" in
  HEALTHY) line OK 'Afyx Graph' "$AFYX_VERSION"; printf '     State: %s\n' "$AFYX_STATE" ;;
  'NOT INSTALLED') line INFO 'Afyx Graph' 'not installed (optional)' ;;
  *) line WARN 'Afyx Graph' "$AFYX_STATE: $AFYX_DETAIL" ;;
esac
for id in afyx-odoo-engineering afyx-context afyx-forge; do
  afyx_component_evaluate "$id"
  name="$(afyx_component_field "$id" name)"
  case "$AFYX_STATE" in
    HEALTHY) line OK "$name" "$AFYX_VERSION" ;;
    'NOT INSTALLED') line INFO "$name" 'not installed (optional)' ;;
    *) line WARN "$name" "$AFYX_STATE: $AFYX_DETAIL" ;;
  esac
done
if [[ -n "${AFYX_CONTEXT_STATE_DIR:-}" ]]; then
  ace_cli="$context_root/current/dist/cli.js"
  if [[ -f "$ace_cli" ]] && ace_gc="$(node "$ace_cli" retention-status --state "$AFYX_CONTEXT_STATE_DIR" 2>/dev/null)"; then
    case "$ace_gc" in
      *'"status":"FAIL"'*|*'"status":"RUNNING"'*) line WARN "ACE garbage collection" "$ace_gc" ;;
      *) line INFO "ACE garbage collection" "$ace_gc" ;;
    esac
  else line WARN "ACE garbage collection" "retention status is unavailable for the configured state directory"; fi
fi
mcp_lock="${CODEX_HOME:-$HOME/.codex}/.afyx-codex-mcp.lock"
if [[ -f "$mcp_lock" || -d "$mcp_lock/.ace-lock" || -L "$mcp_lock" ]]; then
  line WARN 'Codex MCP transaction lock' 'Owner requires verification. Use verify with the same provider scope before recovery.'
fi
for remnant in "$skills_root"/.*.afyx-retired-rollback "$skills_root"/.*.afyx-stage; do
  if [[ -e "$remnant" || -L "$remnant" ]]; then
    line WARN 'Skill transaction remnant' 'Review owned target and rollback manifests before recovery.'
    break
  fi
done
afyx_component_evaluate afyx-usage-intelligence
case "$AFYX_STATE" in
  HEALTHY) line OK 'Afyx Usage Intelligence' ;;
  'NOT INSTALLED') if [[ "$AFYX_DETAIL" == 'not installed' ]]; then line INFO 'Afyx Usage Intelligence' 'not installed (optional)'; else line INFO 'Afyx Usage Intelligence' "$AFYX_DETAIL"; fi ;;
  *) line WARN 'Afyx Usage Intelligence' "$AFYX_STATE: $AFYX_DETAIL" ;;
esac
printf '\nENVIRONMENT\n'
codex_version="$(tool_version codex --version || true)"
extension_detected=false
for extension in "$HOME"/.vscode/extensions/openai.chatgpt-*; do [[ -d "$extension" ]] && { extension_detected=true; break; }; done
if [[ -n "$codex_version" ]]; then line OK 'Codex CLI' "$codex_version"; else line INFO 'Codex CLI' 'not found'; fi
if "$extension_detected"; then line OK 'VS Code extension' 'detected'; else line INFO 'VS Code extension' 'not detected'; fi
antigravity_version="$(tool_version agy --version || tool_version antigravity --version || true)"
antigravity_extension=false
for extension in "$HOME"/.vscode/extensions/google.google-antigravity-* "$HOME"/.vscode-server/extensions/google.google-antigravity-*; do [[ -d "$extension" ]] && { antigravity_extension=true; break; }; done
claude_version="$(tool_version claude --version || true)"
claude_extension=false
claude_state='CLAUDE_HOST_NOT_FOUND'
if command -v node >/dev/null 2>&1 && [[ -f "$script_dir/afyx-lifecycle-probe.mjs" ]]; then
  claude_host_json="$(node "$script_dir/afyx-lifecycle-probe.mjs" --json 2>/dev/null || true)"
  if [[ "$claude_host_json" == *'"extensionPresent":true'* ]]; then claude_extension=true; fi
  parsed_state="$(printf '%s' "$claude_host_json" | grep -Eo '"state":"[A-Z0-9_]+"' | head -n 1 | sed -E 's/^"state":"//; s/"$//')"
  [[ -n "$parsed_state" ]] && claude_state="$parsed_state"
else
  for extension in "$HOME"/.vscode/extensions/anthropic.claude-code-* "$HOME"/.vscode-insiders/extensions/anthropic.claude-code-* "$HOME"/.vscode-server/extensions/anthropic.claude-code-*; do [[ -d "$extension" ]] && { claude_extension=true; break; }; done
  if [[ -n "$claude_version" ]] && "$claude_extension"; then claude_state='CLAUDE_CLI_AND_EXTENSION_PRESENT'
  elif [[ -n "$claude_version" ]]; then claude_state='CLAUDE_CLI_PRESENT'
  elif "$claude_extension"; then claude_state='CLAUDE_VSCODE_EXTENSION_PRESENT'
  fi
fi
if [[ -n "$antigravity_version" ]]; then line OK 'Antigravity host' "$antigravity_version"; elif "$antigravity_extension"; then line OK 'Antigravity host' 'VS Code extension detected'; else line INFO 'Antigravity host' 'not found (optional)'; fi
case "$claude_state" in
  CLAUDE_CLI_AND_EXTENSION_PRESENT) line OK 'Claude Code host' "$claude_version + VS Code extension detected (runtime/auth unverified)" ;;
  CLAUDE_CLI_PRESENT) line OK 'Claude Code host' "$claude_version (runtime/auth unverified)" ;;
  CLAUDE_DESKTOP_CODE_CONFIG_PRESENT)
    if [[ "${claude_host_json:-}" == *'"hostEvidence":"desktop-app"'* ]]; then line INFO 'Claude Code host' 'Claude Desktop detected (Code tab shares ~/.claude); runtime/auth unverified'
    else line WARN 'Claude Code host' 'Only ~/.claude/settings.json found (weak evidence); install a Claude Code CLI or extension for verified MCP registration'; fi ;;
  CLAUDE_VSCODE_EXTENSION_PRESENT) line INFO 'Claude Code host' 'VS Code extension detected (CLI absent; configuration supported, runtime/auth unverified)' ;;
  CLAUDE_HOST_DETECTION_UNVERIFIED) line WARN 'Claude Code host' 'unverified or obsolete extension directory detected; not treated as installed' ;;
  *) line INFO 'Claude Code host' 'not found (optional)' ;;
esac
if [[ -z "$codex_version" ]] && ! "$extension_detected" && [[ -z "$antigravity_version" && -z "$claude_version" ]] && ! "$antigravity_extension" && ! "$claude_extension"; then
  line INFO 'Provider host' 'none detected; component-only installation remains supported'
fi
git_version="$(tool_version git --version || true)"
if [[ -n "$git_version" ]]; then line OK 'Git' "$git_version"; else line WARN 'Git' 'not found; required for source and freshness checks'; fi
python_version="$(tool_version python3 --version || tool_version python --version || true)"
if [[ -n "$python_version" ]]; then line OK 'Python' "$python_version (optional: validators and evals)"; else line INFO 'Python' 'not found (optional: validators and evals)'; fi
line OK 'Bash' "${BASH_VERSION:-unknown} ($(afyx_platform))"

printf '\nPROJECT\n'
project_json="$(bash "$script_dir/afyx-project.sh" --path "$project_path" --format json)"
jget() { printf '%s' "$project_json" | grep -Eo "\"$1\":(\"[^\"]*\"|[^,}]*)" | head -n 1 | sed -E "s/^\"$1\"://; s/^\"//; s/\"$//"; }
project_root="$(jget project_root)"
printf '     Root: %s (%s)\n' "$project_root" "$(jget root_evidence)"
if [[ "$(jget detected)" == true ]]; then
  line OK 'Odoo detected'
  major="$(jget major_version)"
  case "$(jget version_status)" in
    proven) line OK "Version: $major" 'proven by source evidence' ;;
    inferred) line OK "Version: $major" 'inferred from repository evidence; confirm before version-specific work' ;;
    conflict) line WARN 'Version' 'conflicting evidence; do not guess (see scripts/afyx-project.sh --format text)' ;;
    unsupported) line WARN 'Version' 'outside the supported Odoo 10-20 range' ;;
    *) line WARN 'Version' 'no version evidence found' ;;
  esac
  conflicts="$(printf '%s' "$project_json" | sed -E 's/.*"conflicts":\[([^]]*)\].*/\1/' | grep -Eo '\{"source":"[^"]*","major":[0-9]+\}' || true)"
  if [[ -n "$conflicts" ]]; then
    printf '%s\n' "$conflicts" | while IFS= read -r item; do
      source="$(printf '%s' "$item" | sed -E 's/.*"source":"([^"]*)".*/\1/')"; other="$(printf '%s' "$item" | sed -E 's/.*"major":([0-9]+).*/\1/')"
      printf '[WARN] Version evidence disagrees — %s says %s\n' "$source" "$other"
    done
    warnings=$((warnings + $(printf '%s\n' "$conflicts" | grep -c .)))
  fi
  roots="$(printf '%s' "$project_json" | sed -E 's/.*"addon_roots":\[([^]]*)\].*/\1/' | tr -d '"' | sed 's/,/, /g')"
  [[ -n "$roots" ]] && printf '     Addon roots: %s\n' "$roots"
else
  line INFO "Project type: $(jget project_type)" 'no Odoo project detected'
fi
graph_freshness "$project_root"
case "$FRESH_STATE" in
  FRESH) line OK 'Afyx Graph index: FRESH' "$FRESH_DETAIL" ;;
  MISSING) line INFO 'Afyx Graph index: MISSING' "$FRESH_DETAIL" ;;
  STALE) line WARN 'Afyx Graph index: STALE' "$FRESH_DETAIL" ;;
  INVALID) line WARN 'Afyx Graph index: INVALID' "$FRESH_DETAIL" ;;
  *) line INFO "Afyx Graph index: $FRESH_STATE" "$FRESH_DETAIL" ;;
esac

historical_ws_mcp="$project_root/.agents/mcp_config.json"
if [[ -f "$historical_ws_mcp" ]]; then
  if grep -Eq '"afyx_graph"|"afyx_workflow"' "$historical_ws_mcp" 2>/dev/null; then
    line WARN 'Antigravity workspace MCP' 'historical .agents/mcp_config.json detected; Antigravity only loads global ~/.gemini/config/mcp_config.json. Migrate or uninstall owned workspace entries explicitly.'
  fi
fi

printf '\n'
if ((failures > 0)); then printf 'NOT READY\n%s\n' 'Next: resolve the [FAIL] items. To install the missing components, preview first: afyx-engineering-kit install --preset recommended --dry-run'; exit 1; fi
if ((warnings > 0)); then printf 'READY (with warnings)\n'; exit 0; fi
printf 'READY\n'
