#!/usr/bin/env bash
set -euo pipefail
report_json=false
skip_provider_configuration=false
verification_rows=()

PACKAGE_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"

skills_root="${CODEX_SKILLS_ROOT:-$HOME/.agents/skills}"
skills_root_explicit=false
codex_home="${CODEX_HOME:-$HOME/.codex}"
config="$codex_home/config.toml"
graph_root="${AFYX_GRAPH_RUNTIME_ROOT:-$HOME/.afyx/graph}"
context_root="${AFYX_CONTEXT_RUNTIME_ROOT:-$HOME/.afyx/context}"
forge_root="${AFYX_FORGE_RUNTIME_ROOT:-$HOME/.afyx/forge}"
core_failure=false
preset=
custom_component_list=
provider_list=codex
provider_explicit=false
claude_home="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
provider_scope=global
workspace_root="$PWD"
gemini_home="${AFYX_GEMINI_HOME:-$HOME/.gemini}"

usage() {
  printf '%s\n' 'Usage: ./verify.sh [--skills-root PATH] [--context-runtime-root PATH] [--forge-runtime-root PATH] [--provider codex|antigravity|claude|claude-desktop[,..]] [--provider-scope global|workspace] [--workspace-root PATH] [--gemini-home PATH] [--claude-home PATH] [--preset minimal|recommended|full|custom] [--custom-component ID]'
}

source "$PACKAGE_ROOT/scripts/lib/afyx-cli-options.sh"
seen_value_options=' '
while (($#)); do
  case "$1" in
    --skills-root|--context-runtime-root|--forge-runtime-root|--preset|--provider|--provider-scope|--workspace-root|--gemini-home|--claude-home)
      afyx_require_single_option_value "$@" || exit 2
      ;;
  esac
  case "$1" in
    --skills-root) afyx_require_option_value "$@" || exit 2; skills_root="$2"; skills_root_explicit=true; shift 2 ;;
    --context-runtime-root) afyx_require_option_value "$@" || exit 2; context_root="$2"; shift 2 ;;
    --forge-runtime-root) afyx_require_option_value "$@" || exit 2; forge_root="$2"; shift 2 ;;
    --report-json) report_json=true; shift ;;
    --skip-provider-configuration) skip_provider_configuration=true; shift ;;
    --preset) afyx_require_option_value "$@" || exit 2; preset="$2"; shift 2 ;;
    --custom-component) afyx_require_option_value "$@" || exit 2; custom_component_list="${custom_component_list:+$custom_component_list;}$2"; shift 2 ;;
    --provider) afyx_require_option_value "$@" || exit 2; provider_list="$2"; provider_explicit=true; shift 2 ;;
    --provider-scope) afyx_require_option_value "$@" || exit 2; provider_scope="$2"; shift 2 ;;
    --workspace-root) afyx_require_option_value "$@" || exit 2; workspace_root="$2"; shift 2 ;;
    --gemini-home) afyx_require_option_value "$@" || exit 2; gemini_home="$2"; shift 2 ;;
    --claude-home) afyx_require_option_value "$@" || exit 2; claude_home="$2"; shift 2 ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
done
case "$provider_scope" in global|workspace) ;; *) printf 'Unknown provider scope: %s\n' "$provider_scope" >&2; exit 2 ;; esac
old_ifs=$IFS; IFS=','
claude_extension=false
if command -v node >/dev/null 2>&1; then
  claude_host_json="$(node "$PACKAGE_ROOT/scripts/afyx-lifecycle-probe.mjs" --json 2>/dev/null || true)"
  [[ "$claude_host_json" != *'"configurationSupported":true'* ]] || claude_extension=true
fi
if [[ ",$provider_list," == *,claude-desktop,* && "$provider_scope" != global ]]; then printf "%s\n" "Claude Desktop requires global scope." >&2; exit 2; fi
for provider_id in $provider_list; do case "$provider_id" in codex|antigravity|claude|claude-desktop) ;; *) printf 'Unknown provider: %s\n' "$provider_id" >&2; exit 2 ;; esac; done
IFS=$old_ifs
if [[ "$skills_root_explicit" == false && "$provider_scope" == workspace && ",$provider_list," == *,antigravity,* ]]; then
  skills_root="$workspace_root/.agents/skills"
fi
additional_skill_roots=()
if [[ ",$provider_list," == *,codex,* ]]; then
  codex_home_skills="$codex_home/skills"
  # Codex reads ~/.agents/skills itself, and $name loads nothing when two skills share that name. Its own folder is only for another skills root.
  if [[ "$skills_root" == "$HOME/.agents/skills" ]]; then :
  elif [[ "$skills_root" != "$codex_home_skills" ]]; then additional_skill_roots+=("$codex_home_skills"); fi
fi
if [[ ",$provider_list," == *,claude,* ]]; then
  claude_skills="$claude_home/skills"
  [[ "$provider_scope" == workspace ]] && claude_skills="$workspace_root/.claude/skills"
  if [[ "$skills_root_explicit" == false && "$provider_list" == claude ]]; then skills_root="$claude_skills"; fi
  [[ "$skills_root" == "$claude_skills" ]] || additional_skill_roots+=("$claude_skills")
fi
if [[ "$provider_scope" == global && ",$provider_list," == *,antigravity,* ]]; then
  antigravity_config_skills="$gemini_home/config/skills"
  antigravity_cli_skills="$gemini_home/antigravity-cli/skills"
  antigravity_ide_skills="$gemini_home/antigravity/skills"
  if [[ "$skills_root_explicit" == false && "$provider_list" == antigravity ]]; then skills_root="$antigravity_config_skills"; fi
  [[ "$skills_root" == "$antigravity_config_skills" ]] || additional_skill_roots+=("$antigravity_config_skills")
  [[ "$skills_root" == "$antigravity_cli_skills" ]] || additional_skill_roots+=("$antigravity_cli_skills")
  [[ "$skills_root" == "$antigravity_ide_skills" ]] || additional_skill_roots+=("$antigravity_ide_skills")
fi

result() {
  local state="$1" label="$2" detail="${3:-}"
  verification_rows+=("$state" "$label" "$detail")
  [[ -n "$detail" ]] && printf '[%s] %s — %s\n' "$state" "$label" "$detail" || printf '[%s] %s\n' "$state" "$label"
}

# One component truth: scripts/components.json, read through the shared library.
# shellcheck source=scripts/lib/afyx-components.sh
. "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/scripts/lib/afyx-components.sh"
# shellcheck source=scripts/lib/afyx-skill-lifecycle.sh
. "$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)/scripts/lib/afyx-skill-lifecycle.sh"
if [[ -n "$preset" ]] && ! afyx_preset_valid "$preset"; then printf 'Unknown preset: %s\n' "$preset" >&2; exit 2; fi
if [[ -n "$custom_component_list" && "$preset" != custom ]]; then printf '%s\n' '--custom-component requires --preset custom.' >&2; exit 2; fi
old_ifs=$IFS; IFS=';'
for custom_id in $custom_component_list; do
    case "$custom_id" in
      prompt-master|headroom) printf "Component '%s' is retired from Afyx Kit and remains externally/user managed; no changes were made.\n" "$custom_id" >&2; exit 2 ;;
      efficient-coding|odoo-engineering|afyx-efficient-coding|afyx-odoo-engineering|afyx-engineering-expert|afyx-ui-architect|afyx-graph|afyx-context|afyx-forge|codex-usage-tracking|afyx-usage-intelligence) ;;
      *) printf 'Unknown custom component: %s\n' "$custom_id" >&2; exit 2 ;;
    esac
done
IFS=$old_ifs

verify_component_evaluate() {
  local id="$1" owner target expected_rev kit_rev manifest rev
  afyx_component_evaluate "$id"
  if [[ -n "$preset" && "$(afyx_component_field "$id" type)" == skill && "$AFYX_STATE" != 'NOT INSTALLED' ]]; then
    owner="$(afyx_component_field "$id" ownership)"; target="$(afyx_component_root "$id")"
    afyx_classify_skill "$target" "$id" "$owner"
    case "$AFYX_OWNERSHIP_STATE" in
      AFYX_OWNED_UNMODIFIED|EXTERNAL_UPSTREAM) ;;
      AFYX_OWNED_MODIFIED) AFYX_STATE=DRIFTED; AFYX_DETAIL='Afyx ownership verified but installed content was modified' ;;
      *) AFYX_STATE=UNKNOWN; AFYX_DETAIL="installed ownership is $AFYX_OWNERSHIP_STATE" ;;
    esac
  elif [[ "$(afyx_component_field "$id" type)" == runtime && "$AFYX_STATE" == HEALTHY ]]; then
    target="$(afyx_component_root "$id")"
    kit_rev=
    if command -v git >/dev/null 2>&1 && [[ -e "$PACKAGE_ROOT/.git" ]]; then
      kit_rev="$(git -C "$PACKAGE_ROOT" rev-parse HEAD 2>/dev/null || true)"
    elif [[ -f "$PACKAGE_ROOT/.afyx-source-revision" ]]; then
      kit_rev="$(tr -d '[:space:]' < "$PACKAGE_ROOT/.afyx-source-revision")"
    fi
    expected_rev="$kit_rev"
    if [[ "$id" == afyx-graph && -f "$PACKAGE_ROOT/afyx-graph/engine/release/RELEASE-MANIFEST.json" ]]; then
      rev="$(sed -n 's/.*"source_revision"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{40\}\)".*/\1/p' "$PACKAGE_ROOT/afyx-graph/engine/release/RELEASE-MANIFEST.json" | head -n 1)"
      if [[ -n "$rev" ]] && { [[ ! -e "$PACKAGE_ROOT/.git" ]] || [[ "${AFYX_GRAPH_ACCEPT_LOCAL_CACHE:-}" == 1 ]] || [[ "$rev" == "$kit_rev" ]]; }; then
        expected_rev="$rev"
      fi
    fi
    afyx_runtime_drift "$id" "$target" "$expected_rev"
  fi
}

kit_pkg_version="$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$PACKAGE_ROOT/package.json" | head -n 1)"
printf 'AFYX Engineering Kit v%s — readiness verification (Linux/macOS Bash)\n' "${kit_pkg_version:-UNKNOWN}"
for provider_id in $(afyx_provider_ids); do
  result INFO "Provider adapter: $(afyx_provider_field "$provider_id" name)" "primary=$(afyx_provider_field "$provider_id" primary); ownership=$(afyx_provider_field "$provider_id" ownership_class); capabilities=$(afyx_provider_field "$provider_id" capabilities); policy=$(afyx_provider_field "$provider_id" configuration_policy)"
done
if [[ -n "$preset" ]]; then
  result INFO 'Desired state plan' "$(afyx_control_plan_identity "$preset" "$custom_component_list" "$provider_list")"
  for plan_id in $(afyx_component_ids); do
    verify_component_evaluate "$plan_id"; plan_state="$AFYX_STATE"
    afyx_control_classify "$plan_id" "$plan_state" "$preset" "$custom_component_list" "$provider_list"
    plan_desired="$AFYX_DESIRED"
    if [[ ( "$plan_id" == 'codex-usage-tracking' || "$plan_id" == 'afyx-usage-intelligence' ) && ( "$skip_provider_configuration" == true || ",$provider_list," != *",codex,"* ) ]]; then
      plan_desired=false
    fi
    if [[ "$AFYX_DRIFT" == IN_SYNC ]]; then result OK "Plan/$plan_id" IN_SYNC
    elif [[ "$AFYX_DRIFT" == NOT_APPLICABLE || "$plan_desired" != true ]]; then result INFO "Plan/$plan_id" "$AFYX_DRIFT; preserved"
    else result FAIL "Plan/$plan_id" "$AFYX_DRIFT; ownership=$AFYX_ACTUAL_OWNERSHIP; repair=$AFYX_REPAIR"; core_failure=true; fi
  done
fi
for additional_root in ${additional_skill_roots[@]+"${additional_skill_roots[@]}"}; do
  for component_id in $(afyx_component_ids); do
    [[ "$(afyx_component_field "$component_id" type)" == skill && "$(afyx_component_field "$component_id" ownership)" == afyx ]] || continue
    target="$additional_root/$(afyx_component_field "$component_id" install_path)"
    desired=false
    if [[ -n "$preset" ]]; then afyx_component_desired "$component_id" "$preset" "$custom_component_list" "$provider_list" && desired=true || :; elif [[ -e "$target" ]]; then desired=true; fi
    afyx_classify_skill "$target" "$component_id" afyx
    if [[ "$AFYX_OWNERSHIP_STATE" == AFYX_OWNED_UNMODIFIED ]]; then result OK "Provider skill/$component_id" "$additional_root; ownership verified"
    elif [[ "$desired" == true ]] && { ! "$skip_provider_configuration" || [[ "$AFYX_OWNERSHIP_STATE" != NOT_INSTALLED ]]; }; then result FAIL "Provider skill/$component_id" "$additional_root; $AFYX_OWNERSHIP_STATE"; core_failure=true
    else result INFO "Provider skill/$component_id" "$additional_root; not selected"; fi
  done
done
if [[ -n "$preset" ]] && ! "$skip_provider_configuration" && [[ -n "$provider_list" ]]; then
  for component_id in afyx-context afyx-forge; do
    afyx_component_desired "$component_id" "$preset" "$custom_component_list" "$provider_list" || continue
    if [[ "$component_id" == afyx-context && "${AFYX_CONTEXT_OPT_IN:-}" == 0 ]]; then continue; fi
    for companion_root in ${additional_skill_roots[@]+"${additional_skill_roots[@]}"}; do
      [[ -n "$companion_root" ]] || continue
      afyx_classify_skill "$companion_root/$component_id" "$component_id" afyx
      if [[ "$AFYX_OWNERSHIP_STATE" == AFYX_OWNED_UNMODIFIED ]]; then
        result OK "Provider companion/$component_id" "$companion_root; ownership verified"
      elif [[ "$AFYX_OWNERSHIP_STATE" == NOT_INSTALLED ]]; then
        result INFO "Provider companion/$component_id" "$companion_root; provider integration is not configured"
      else
        result FAIL "Provider companion/$component_id" "$companion_root; $AFYX_OWNERSHIP_STATE"
        core_failure=true
      fi
    done
  done
fi
case "$(uname -s)" in Darwin) verify_os=macOS ;; Linux) verify_os=Linux ;; *) verify_os="$(uname -s)"; core_failure=true ;; esac
result OK 'OS/architecture [REQUIRED]' "$verify_os / $(uname -m)"
result OK 'Platform shell [REQUIRED]' "Bash ${BASH_VERSION}"
if command -v git >/dev/null 2>&1; then result OK 'Git [REQUIRED]' "$(git --version)"; else result FAIL 'Git [REQUIRED]' 'missing; install Git with the documented OS package manager'; core_failure=true; fi
if command -v node >/dev/null 2>&1; then
  node_text="$(node --version 2>/dev/null || true)"
  if afyx_graph_node_supported "$node_text"; then result OK 'Node.js [COMPONENT_REQUIRED:Afyx Graph]' "$node_text"
  else result WARN 'Node.js [COMPONENT_REQUIRED:Afyx Graph]' "$node_text; requires $AFYX_GRAPH_NODE_REQUIREMENT"; fi
else result INFO 'Node.js [COMPONENT_REQUIRED:Afyx Graph]' 'missing; install from https://nodejs.org/ before selecting Afyx Graph'; fi
if command -v npm >/dev/null 2>&1; then result OK 'npm [BUILD_ONLY:Afyx Graph]' "$(npm --version)"; else result INFO 'npm [BUILD_ONLY:Afyx Graph]' 'missing; required only for local artifact fallback'; fi
if command -v tar >/dev/null 2>&1 && { command -v shasum >/dev/null 2>&1 || command -v sha256sum >/dev/null 2>&1; }; then result OK 'Archive/checksum [COMPONENT_REQUIRED:Afyx Graph]' 'tar and SHA-256 tool available'; else result WARN 'Archive/checksum [COMPONENT_REQUIRED:Afyx Graph]' 'tar or SHA-256 tool missing'; fi
codex_detected=false
if command -v codex >/dev/null 2>&1; then
  codex_detected=true
  if version="$(codex --version 2>/dev/null)"; then result OK 'Codex CLI' "$version"; elif [[ ",$provider_list," == *,codex,* ]]; then result FAIL 'Codex CLI' 'version command failed'; core_failure=true; else result WARN 'Codex CLI' 'version command failed (not selected)'; fi
else result SKIP 'Codex CLI' 'PROVIDER_NOT_INSTALLED'; fi
extension_detected=false
for extension in "$HOME"/.vscode/extensions/openai.chatgpt-*; do [[ -d "$extension" ]] && { extension_detected=true; break; }; done
if "$extension_detected"; then result OK 'VS Code extension' 'detected'; else result INFO 'VS Code extension' 'not detected'; fi
if "$provider_explicit" && ! "$skip_provider_configuration"; then
  if [[ ",$provider_list," == *,codex,* ]] && ! "$codex_detected"; then
    result FAIL 'Codex provider' 'selected native Codex CLI is unavailable; VS Code extension alone cannot register MCP'; core_failure=true
  fi
  if [[ ",$provider_list," == *,antigravity,* ]]; then
    if command -v agy >/dev/null 2>&1 || command -v antigravity >/dev/null 2>&1; then
      result OK 'Antigravity provider' 'compatible CLI detected'
    else result FAIL 'Antigravity provider' 'selected CLI is unavailable'; core_failure=true; fi
  fi
  if [[ ",$provider_list," == *,claude,* ]]; then
    if command -v claude >/dev/null 2>&1 || "$claude_extension"; then
      result OK 'Claude Code provider' 'CLI or supported VS Code extension detected'
    else result FAIL 'Claude Code provider' 'selected CLI and extension are unavailable'; core_failure=true; fi
  fi
fi

required_skill_ids='afyx-efficient-coding'
if [[ -n "$preset" ]]; then
  required_skill_ids=
  for component_id in $(afyx_component_ids); do
    [[ "$(afyx_component_field "$component_id" type)" == skill ]] || continue
    afyx_component_desired "$component_id" "$preset" "$custom_component_list" "$provider_list" && required_skill_ids="${required_skill_ids:+$required_skill_ids }$component_id"
  done
fi
for component_id in $required_skill_ids; do
  verify_component_evaluate "$component_id"
  component_name="$(afyx_component_field "$component_id" name)"
  if [[ "$AFYX_STATE" == HEALTHY ]]; then result OK "$component_name" "$AFYX_DETAIL"
  else result FAIL "$component_name" "$AFYX_STATE: $AFYX_DETAIL"; core_failure=true; fi
done

case " $required_skill_ids " in
  *" afyx-odoo-engineering "*) ;;
  *)
    verify_component_evaluate afyx-odoo-engineering
    case "$AFYX_STATE" in
      HEALTHY) result OK 'Afyx Odoo Engineering' "$AFYX_VERSION; optional skill valid" ;;
      'NOT INSTALLED') result INFO 'Afyx Odoo Engineering' 'not installed (optional)' ;;
      *) result WARN 'Afyx Odoo Engineering' "$AFYX_STATE: $AFYX_DETAIL (optional)" ;;
    esac
    ;;
esac

case " $required_skill_ids " in
  *" afyx-odoo-engineering "*) ;;
  *)
    verify_component_evaluate afyx-odoo-engineering
    case "$AFYX_STATE" in
      HEALTHY) result OK 'Afyx Odoo Engineering' "$AFYX_VERSION; optional skill valid" ;;
      'NOT INSTALLED') result INFO 'Afyx Odoo Engineering' 'not installed (optional)' ;;
      *) result WARN 'Afyx Odoo Engineering' "$AFYX_STATE: $AFYX_DETAIL (optional)" ;;
    esac
    ;;
esac

verify_component_evaluate afyx-engineering-expert
case "$AFYX_STATE" in
  HEALTHY) result OK 'Afyx Engineering Expert' "$AFYX_VERSION; optional skill valid" ;;
  'NOT INSTALLED') result INFO 'Afyx Engineering Expert' 'not installed (optional)' ;;
  *) result WARN 'Afyx Engineering Expert' "$AFYX_STATE: $AFYX_DETAIL (optional)" ;;
esac

verify_component_evaluate afyx-ui-architect
case "$AFYX_STATE" in
  HEALTHY) result OK 'Afyx UI Architect' "$AFYX_VERSION; optional skill valid" ;;
  'NOT INSTALLED') result INFO 'Afyx UI Architect' 'not installed (optional)' ;;
  *) result WARN 'Afyx UI Architect' "$AFYX_STATE: $AFYX_DETAIL (optional)" ;;
esac

verify_component_evaluate afyx-graph
case "$AFYX_STATE" in
  'NOT INSTALLED') result INFO 'Afyx Graph' 'not installed (optional)' ;;
  HEALTHY)
    graph_cli="$AFYX_PATH/bin/afyx-graph"
    if [[ ! -x "$graph_cli" ]]; then
      graph_cli="$AFYX_PATH/current/bin/afyx-graph"
    fi
    if ! node -e "require('node:sqlite')" >/dev/null 2>&1; then
      result FAIL 'Afyx Graph' "Node.js $(node --version 2>/dev/null || printf 'is missing and') cannot load node:sqlite; Afyx Graph requires $AFYX_GRAPH_NODE_REQUIREMENT"; core_failure=true
    elif graph_reported="$($graph_cli --version 2>/dev/null)" && [[ "$graph_reported" == *"$AFYX_VERSION"* ]] && "$graph_cli" help >/dev/null 2>&1; then
      result OK 'Afyx Graph' "$graph_reported; executable verification passed"
    else result FAIL 'Afyx Graph' 'metadata is healthy but executable verification failed'; core_failure=true; fi
    ;;
  INCOMPLETE) result WARN 'Afyx Graph' 'incomplete Afyx-owned runtime (optional)' ;;
  INVALID) result WARN 'Afyx Graph' 'invalid metadata (optional)' ;;
  *) result WARN 'Afyx Graph' "state $AFYX_STATE: $AFYX_DETAIL (optional)" ;;
esac
if [[ "$AFYX_STATE" == HEALTHY && ",$provider_list," == *,codex,* && "$provider_scope" == global ]] &&
  command -v node >/dev/null 2>&1 && "$codex_detected" && ! "$skip_provider_configuration"; then
  set +e
  integration_json="$(node "$PACKAGE_ROOT/scripts/afyx-mcp-integration.mjs" --node "$(command -v node)" --entry "$AFYX_PATH/current/lib/dist/bin/afyx-graph.js" --codex "$(command -v codex)" --codex-home "$codex_home" 2>/dev/null)"
  set -e
  integration_state="$(printf '%s' "$integration_json" | sed -n 's/.*"mcp":"\([^"]*\)".*/\1/p')"
  integration_detail="$(printf '%s' "$integration_json" | sed -n 's/.*"detail":"\([^"]*\)".*/\1/p')"
  case "$integration_state" in
    MCP_REACHABLE) level=OK ;;
    MCP_NOT_CONFIGURED)
      level=INFO
      if [[ -n "$preset" ]] && afyx_component_desired afyx-graph "$preset" "$custom_component_list" "$provider_list"; then level=FAIL; core_failure=true; fi
      ;;
    *) level=FAIL; core_failure=true ;;
  esac
  result "$level" 'Afyx Graph MCP' "${integration_state:-MCP_BLOCKED}: ${integration_detail:-integration status unavailable}"
elif [[ "$AFYX_STATE" == HEALTHY ]] && command -v node >/dev/null 2>&1; then
  if [[ ",$provider_list," != *,codex,* || "$provider_scope" != global ]] || "$skip_provider_configuration"; then
    result SKIP 'Codex Graph MCP registration' 'PROVIDER_NOT_SELECTED'
  else
    result SKIP 'Codex Graph MCP registration' 'PROVIDER_NOT_INSTALLED'
  fi
  if graph_probe="$(AFYX_PROBE_MODULE="$PACKAGE_ROOT/scripts/afyx-mcp-integration.mjs" AFYX_PROBE_ENTRY="$AFYX_PATH/current/lib/dist/bin/afyx-graph.js" node --input-type=module -e '
    import { pathToFileURL } from "node:url";
    const { probeMcp } = await import(pathToFileURL(process.env.AFYX_PROBE_MODULE).href);
    const result = await probeMcp(process.execPath, process.env.AFYX_PROBE_ENTRY);
    console.log(result.detail);
    if (!result.ok) process.exitCode = 1;
  ' 2>&1)"; then
    result OK 'Afyx Graph MCP' "$graph_probe; direct standalone handshake"
  else result FAIL 'Afyx Graph MCP' "direct standalone handshake failed: $graph_probe"; core_failure=true; fi
elif [[ "$AFYX_STATE" != HEALTHY ]]; then result INFO 'Afyx Graph MCP' 'MCP_BLOCKED: Graph runtime unavailable'
else result INFO 'Afyx Graph MCP' 'MCP_NOT_CONFIGURED'; fi
if [[ ",$provider_list," == *,antigravity,* && "$AFYX_STATE" == HEALTHY ]] && command -v node >/dev/null 2>&1 && ! "$skip_provider_configuration"; then
  set +e
  provider_json="$(node "$PACKAGE_ROOT/scripts/afyx-provider-integration.mjs" --providers antigravity --scope "$provider_scope" --workspace-root "$workspace_root" --gemini-home "$gemini_home" --node "$(command -v node)" --entry "$AFYX_PATH/current/lib/dist/bin/afyx-graph.js" 2>/dev/null)"; provider_exit=$?
  set -e
  provider_state="$(printf '%s' "$provider_json" | sed -n 's/.*"status":"\([^"]*\)".*/\1/p')"
  case "$provider_state" in READY|CONFIGURED_RESTART_REQUIRED) result OK 'Antigravity MCP' "$provider_state" ;; BLOCKED|INCOMPATIBLE) result FAIL 'Antigravity MCP' "$provider_json"; core_failure=true ;; *) result INFO 'Antigravity MCP' "${provider_state:-UNAVAILABLE}" ;; esac
  : "$provider_exit"
fi
if [[ ",$provider_list," == *,claude-desktop,* && "$AFYX_STATE" == HEALTHY ]] && ! "$skip_provider_configuration"; then
  if desk_result="$(node "$PACKAGE_ROOT/scripts/afyx-provider-integration.mjs" --providers claude-desktop --scope global --workspace-root "$workspace_root" --node "$(command -v node)" --entry "$AFYX_PATH/current/lib/dist/bin/afyx-graph.js" --verify)" && [[ "$desk_result" == *'"status":"CONFIGURED_RESTART_REQUIRED"'* ]]; then
    result OK 'Claude Desktop MCP' 'Configuration verified. Restart Claude Desktop.'
  else
    result FAIL 'Claude Desktop MCP' 'Configuration or independent MCP handshake could not be verified'
    core_failure=true
  fi
  desktop_install_root="${AFYX_INSTALL_ROOT:-$HOME/.afyx}"
  desktop_bridge_root="${AFYX_HOST_BRIDGE_RUNTIME_ROOT:-$desktop_install_root/host-bridge}"
  if bridge_result="$(node "$PACKAGE_ROOT/scripts/afyx-host-bridge-lifecycle.mjs" --runtime-root "$desktop_bridge_root")" &&
    [[ "$bridge_result" == *'"status":"READY"'* ]] &&
    desk_result="$(node "$PACKAGE_ROOT/scripts/afyx-provider-integration.mjs" --providers claude-desktop --scope global --workspace-root "$workspace_root" --node "$(command -v node)" --entry "$desktop_bridge_root/current/afyx-host-bridge.mjs" --install-root "$desktop_install_root" --server afyx_workflow --mode workflow --verify)" &&
    [[ "$desk_result" == *'"status":"READY"'* || "$desk_result" == *'"status":"CONFIGURED_RESTART_REQUIRED"'* ]]; then
    result OK 'Claude Desktop workflow MCP' 'Configuration and independent MCP handshake verified'
  else
    result FAIL 'Claude Desktop workflow MCP' 'Configuration or independent MCP handshake could not be verified'
    core_failure=true
  fi
fi
if [[ ",$provider_list," == *,claude,* && "$AFYX_STATE" == HEALTHY ]] && command -v node >/dev/null 2>&1 && ! "$skip_provider_configuration"; then
  set +e
  claude_verify_args=("$PACKAGE_ROOT/scripts/afyx-provider-integration.mjs" --providers claude --scope "$provider_scope" --workspace-root "$workspace_root" --node "$(command -v node)" --entry "$AFYX_PATH/current/lib/dist/bin/afyx-graph.js")
  if command -v claude >/dev/null 2>&1; then
    claude_verify_args+=(--claude "$(command -v claude)")
  elif "$claude_extension"; then
    claude_verify_args+=(--claude-extension)
  fi
  [[ -n "${CLAUDE_CONFIG_DIR:-}" ]] && claude_verify_args+=(--claude-config-dir "$CLAUDE_CONFIG_DIR")
  claude_provider_json="$(node "${claude_verify_args[@]}" --verify 2>/dev/null)"; claude_provider_exit=$?
  set -e
  claude_provider_state="$(printf '%s' "$claude_provider_json" | sed -n 's/.*"status":"\([^"]*\)".*/\1/p')"
  case "$claude_provider_state" in READY|CONFIGURED_RESTART_REQUIRED) result OK 'Claude Code MCP' "$claude_provider_state" ;; CONFIGURED_ACTION_REQUIRED) result WARN 'Claude Code MCP' "$claude_provider_json" ;; BLOCKED|INCOMPATIBLE|PARTIAL|UNVERIFIED) result FAIL 'Claude Code MCP' "$claude_provider_json"; core_failure=true ;; *) result INFO 'Claude Code MCP' "${claude_provider_state:-UNAVAILABLE}" ;; esac
  : "$claude_provider_exit"
fi

verify_component_evaluate afyx-context
case "$AFYX_STATE" in
  'NOT INSTALLED') result INFO 'Afyx Context Engine' 'not installed (optional; explicit selection only)' ;;
  HEALTHY)
    context_cli="$AFYX_PATH/current/bin/afyx-context"
    if context_reported="$($context_cli --version 2>/dev/null)" && [[ "$context_reported" == *"$AFYX_VERSION"* ]] && "$context_cli" --help >/dev/null 2>&1; then
      result OK 'Afyx Context Engine' "$context_reported; integrity and executable verification passed; Graph integration remains OFF"
    else result FAIL 'Afyx Context Engine' 'metadata is healthy but executable verification failed'; core_failure=true; fi
    ;;
  *) result WARN 'Afyx Context Engine' "$AFYX_STATE: $AFYX_DETAIL (optional)" ;;
esac

verify_component_evaluate afyx-forge
case "$AFYX_STATE" in
  'NOT INSTALLED') result INFO 'Afyx Forge Core' 'not installed (optional; selectable via custom preset)' ;;
  HEALTHY)
    forge_cli="$AFYX_PATH/bin/afyx-forge"
    if bash "$PACKAGE_ROOT/scripts/install-afyx-forge.sh" --runtime-root "$AFYX_PATH" --verify >/dev/null 2>&1 && forge_reported="$("$forge_cli" --version 2>/dev/null)" && [[ "$forge_reported" == *"$AFYX_VERSION"* ]] && "$forge_cli" doctor >/dev/null 2>&1; then
      result OK 'Afyx Forge Core' "$forge_reported; integrity and executable verification passed; local A8 GO owner-approved, formal 0/36 waived"
    else result FAIL 'Afyx Forge Core' 'metadata is healthy but integrity or executable verification failed'; core_failure=true; fi
    ;;
  *) result WARN 'Afyx Forge Core' "$AFYX_STATE: $AFYX_DETAIL (optional)" ;;
esac
result INFO 'Usage Tracking' 'not installed; Windows-only runtime'
if ! "$codex_detected"; then result SKIP 'Codex config' 'PROVIDER_NOT_INSTALLED'
elif [[ -f "$config" ]]; then result OK 'Codex config' 'read-only check completed'
else result WARN 'Codex config' 'not found; optional MCP entries unavailable'; fi

emit_verification_contract() {
  if "$report_json"; then node "$PACKAGE_ROOT/scripts/afyx-install-contract.mjs" verification-rows ${verification_rows[@]+"${verification_rows[@]}"}; fi
}
if ! "$skip_provider_configuration"; then
  if [[ ",$provider_list," == *,claude,* && "$provider_scope" == global ]]; then
    if routing="$(node "$PACKAGE_ROOT/scripts/afyx-global-routing.mjs" --providers claude --claude-home "$claude_home" --verify)" && [[ "$routing" == *'"status": "IN_SYNC"'* ]]; then
      result OK 'Claude Code instructions' 'Managed CLAUDE.md block matches'
    else
      result FAIL 'Claude Code instructions' 'Managed CLAUDE.md block unavailable or drifted'; core_failure=true
    fi
  fi
  if [[ ",$provider_list," == *,claude-desktop,* ]]; then
    archive_ids=()
    if [[ -n "$preset" ]]; then
      for id in $(afyx_component_ids); do
        [[ "$(afyx_component_field "$id" type)" == skill ]] || continue
        afyx_component_desired "$id" "$preset" "$custom_component_list" "$provider_list" && archive_ids+=("$id")
      done
    fi
    if node "$PACKAGE_ROOT/scripts/afyx-desktop-skills.mjs" verify "${AFYX_INSTALL_ROOT:-$HOME/.afyx}" ${archive_ids[@]+"${archive_ids[@]}"}; then
      result OK 'Claude Desktop skill archives' 'Owned archive digests match'
    else
      result FAIL 'Claude Desktop skill archives' 'Missing, modified, stale, or unrecorded archive; rerun install for claude-desktop'; core_failure=true
    fi
  fi
fi

if "$core_failure"; then result FAIL 'Core readiness'; emit_verification_contract; exit 1; fi
result OK 'Core readiness' 'ready; optional enhancement warnings do not affect this result'
emit_verification_contract
