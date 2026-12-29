#!/usr/bin/env bash
set -euo pipefail

PACKAGE_ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
kit_pkg_version="$(sed -n 's/^[[:space:]]*"version":[[:space:]]*"\([^"]*\)".*/\1/p' "$PACKAGE_ROOT/package.json" | head -n 1)"
kit_pkg_version="${kit_pkg_version:-UNKNOWN}"
if [[ $# -eq 0 && -t 0 && -t 1 && -z "${CI:-}" && "${AFYX_INSTALL_UI_OWNER:-}" != node ]] && command -v node >/dev/null 2>&1; then
  exec node "$PACKAGE_ROOT/bin/afyx-engineering-kit.mjs" install
fi
BUNDLED_EFFICIENT="$PACKAGE_ROOT/skills/afyx-efficient-coding"
[[ -d "$BUNDLED_EFFICIENT" ]] || BUNDLED_EFFICIENT="$PACKAGE_ROOT/skills/efficient-coding"
source "$PACKAGE_ROOT/scripts/lib/afyx-installer-progress.sh"
BUNDLED_ODOO="$PACKAGE_ROOT/skills/afyx-odoo-engineering"
[[ -d "$BUNDLED_ODOO" ]] || BUNDLED_ODOO="$PACKAGE_ROOT/skills/odoo-engineering"
BUNDLED_EXPERT="$PACKAGE_ROOT/skills/afyx-engineering-expert"
BUNDLED_UI_ARCHITECT="$PACKAGE_ROOT/skills/afyx-ui-architect"
skills_root="${CODEX_SKILLS_ROOT:-$HOME/.agents/skills}"
skills_root_explicit=false
graph_root="${AFYX_GRAPH_RUNTIME_ROOT:-$HOME/.afyx/graph}"
context_root="${AFYX_CONTEXT_RUNTIME_ROOT:-$HOME/.afyx/context}"
forge_root="${AFYX_FORGE_RUNTIME_ROOT:-$HOME/.afyx/forge}"
force=false
validate_only=false
dry_run=false
update_installed=false
component_actions=()
component_action_count=0
preset=
implicit_preset=false
custom_component_list=
offline=false
no_build_fallback=false
allow_dirty_source=false
allow_downgrade=false
skip_graph_mcp=false
provider_list=codex
provider_explicit=false
provider_scope=global
scope_explicit=false
saved_path=false
workspace_root="$PWD"
codex_home="${CODEX_HOME:-$HOME/.codex}"
gemini_home="${AFYX_GEMINI_HOME:-$HOME/.gemini}"
claude_home="${CLAUDE_CONFIG_DIR:-$HOME/.claude}"
claude_config_dir="${CLAUDE_CONFIG_DIR:-}"
skip_provider_configuration=false
portable_workspace=false
plan_json=false
expected_plan=
contract_plan_ready=false
contract_plan_actions=()

usage() {
  printf '%s\n' 'Usage: ./install.sh [--skills-root PATH] [--context-runtime-root PATH] [--forge-runtime-root PATH] [--graph-runtime-root PATH] [--provider codex|antigravity|claude|claude-desktop[,..]] [--provider-scope global|workspace] [--workspace-root PATH] [--codex-home PATH] [--gemini-home PATH] [--claude-home PATH] [--claude-config-dir PATH] [--skip-provider-configuration] [--portable-workspace] [--preset minimal|recommended|full|custom] [--custom-component ID] [--component ID=skip|install|update|repair|adopt] [--update-installed] [--force] [--validate-only] [--dry-run]'
}

source "$PACKAGE_ROOT/scripts/lib/afyx-cli-options.sh"
seen_value_options=' '
while (($#)); do
  case "$1" in
    --skills-root|--context-runtime-root|--forge-runtime-root|--graph-runtime-root|--preset|--provider|--provider-scope|--workspace-root|--codex-home|--gemini-home|--claude-home|--claude-config-dir|--expected-plan)
      afyx_require_single_option_value "$@" || exit 2
      ;;
  esac
  case "$1" in
    --skills-root) (($# >= 2)) && [[ "$2" != -* ]] || { printf '%s\n' '--skills-root requires a value.' >&2; exit 2; }; skills_root="$2"; skills_root_explicit=true; shift 2 ;;
    --context-runtime-root) (($# >= 2)) && [[ "$2" != -* ]] || { printf '%s\n' '--context-runtime-root requires a value.' >&2; exit 2; }; context_root="$2"; shift 2 ;;
    --forge-runtime-root) (($# >= 2)) && [[ "$2" != -* ]] || { printf '%s\n' '--forge-runtime-root requires a value.' >&2; exit 2; }; forge_root="$2"; shift 2 ;;
    --graph-runtime-root) (($# >= 2)) && [[ "$2" != -* ]] || { printf '%s\n' '--graph-runtime-root requires a value.' >&2; exit 2; }; graph_root="$2"; shift 2 ;;
    --force) force=true; shift ;;
    --component) afyx_require_option_value "$@" || exit 2; (($# >= 2)) && [[ "$2" != -* ]] || { printf '%s\n' '--component requires a value.' >&2; exit 2; }; component_actions+=("$2"); component_action_count=$((component_action_count + 1)); shift 2 ;;
    --preset) (($# >= 2)) && [[ "$2" != -* ]] || { printf '%s\n' '--preset requires a value.' >&2; exit 2; }; preset="$2"; shift 2 ;;
    --custom-component) afyx_require_option_value "$@" || exit 2; (($# >= 2)) && [[ "$2" != -* ]] || { printf '%s\n' '--custom-component requires a value.' >&2; exit 2; }; custom_component_list="${custom_component_list:+$custom_component_list;}$2"; shift 2 ;;
    --update-installed) update_installed=true; shift ;;
    --offline) offline=true; shift ;;
    --no-build-fallback) no_build_fallback=true; shift ;;
    --allow-dirty-source) allow_dirty_source=true; shift ;;
    --allow-downgrade) allow_downgrade=true; shift ;;
    --skip-graph-mcp) skip_graph_mcp=true; shift ;;
    --provider) (($# >= 2)) && [[ "$2" != -* ]] || { printf '%s\n' '--provider requires a value.' >&2; exit 2; }; provider_list="$2"; provider_explicit=true; shift 2 ;;
  --provider-scope) (($# >= 2)) && [[ "$2" != -* ]] || { printf '%s\n' '--provider-scope requires a value.' >&2; exit 2; }; provider_scope="$2"; scope_explicit=true; shift 2 ;;
    --workspace-root) (($# >= 2)) && [[ "$2" != -* ]] || { printf '%s\n' '--workspace-root requires a value.' >&2; exit 2; }; workspace_root="$2"; shift 2 ;;
    --codex-home) (($# >= 2)) && [[ "$2" != -* ]] || { printf '%s\n' '--codex-home requires a value.' >&2; exit 2; }; codex_home="$2"; shift 2 ;;
    --gemini-home) (($# >= 2)) && [[ "$2" != -* ]] || { printf '%s\n' '--gemini-home requires a value.' >&2; exit 2; }; gemini_home="$2"; shift 2 ;;
    --claude-home) (($# >= 2)) && [[ "$2" != -* ]] || { printf '%s\n' '--claude-home requires a value.' >&2; exit 2; }; claude_home="$2"; shift 2 ;;
    --claude-config-dir) (($# >= 2)) && [[ "$2" != -* ]] || { printf '%s\n' '--claude-config-dir requires a value.' >&2; exit 2; }; claude_config_dir="$2"; shift 2 ;;
    --skip-provider-configuration) skip_provider_configuration=true; shift ;;
    --portable-workspace) portable_workspace=true; shift ;;
    --plan-json) plan_json=true; shift ;;
    --expected-plan) (($# >= 2)) && [[ "$2" != -* ]] || exit 2; expected_plan="$2"; shift 2 ;;
    --validate-only) validate_only=true; shift ;;
    --dry-run) dry_run=true; shift ;;
    -h|--help) usage; exit 0 ;;
    *) printf 'Unknown option: %s\n' "$1" >&2; usage >&2; exit 2 ;;
  esac
done
if "$update_installed"; then
  saved="$(node "$PACKAGE_ROOT/scripts/afyx-update-preferences.mjs" read "${AFYX_INSTALL_ROOT:-$HOME/.afyx}" "$workspace_root")" || exit 2
  [[ -n "$saved" ]] || { printf 'AFYX_RECEIPT_UNVERIFIED\n' >&2; exit 2; }
  IFS='|' read -r saved_providers saved_preset saved_scope saved_custom saved_skip saved_graph saved_portable saved_path <<< "$saved"
  if ! "$provider_explicit"; then provider_list="$saved_providers"; fi
  provider_explicit=true
  if ! "$scope_explicit"; then provider_scope="$saved_scope"; fi
  if [[ -z "$preset" && "$component_action_count" == 0 && "$force" == false ]]; then
    preset="$saved_preset"
    custom_component_list="${custom_component_list:-$saved_custom}"
  fi
  if [[ "$saved_skip" == true ]]; then skip_provider_configuration=true; fi
  if [[ "$saved_graph" == true ]]; then skip_graph_mcp=true; fi
  if [[ "$saved_portable" == true ]]; then portable_workspace=true; fi
fi
if { "$plan_json" || [[ -n "$expected_plan" ]]; } && [[ -z "$preset" ]]; then
  printf 'Structured planning requires an explicit preset.\n' >&2; exit 2
fi

if [[ "$provider_explicit" == false && "$skip_provider_configuration" == false && -z "$preset" && -t 0 && -t 1 && -z "${CI:-}" && -z "${AFYX_NONINTERACTIVE:-}" && "${AFYX_INSTALL_UI_OWNER:-}" != node ]]; then
  if command -v node >/dev/null 2>&1; then
    exec node "$PACKAGE_ROOT/bin/afyx-engineering-kit.mjs" install
  fi
  detected_providers=
  if command -v agy >/dev/null 2>&1 || command -v antigravity >/dev/null 2>&1; then detected_providers=antigravity; fi
  if command -v claude >/dev/null 2>&1; then detected_providers="${detected_providers:+$detected_providers,}claude"; fi
  if command -v codex >/dev/null 2>&1; then detected_providers="${detected_providers:+$detected_providers,}codex"; fi
  printf 'Provider hosts detected: %s\n' "${detected_providers:-none}"
  read -r -p 'Provider selection: [A] All detected / [R] Recommended Codex / [C] Custom / [S] Skip [A]: ' provider_choice || provider_choice=
  case "$provider_choice" in
    [aA]|[aA][lL][lL]) provider_list="${detected_providers:-codex}" ;;
    [cC]|[cC][uU][sS][tT][oO][mM]) read -r -p 'Provider ids (comma-separated): ' provider_list ;;
    [sS]|[sS][kK][iI][pP]) provider_list=codex; skip_provider_configuration=true ;;
    *) if [[ -n "$detected_providers" ]]; then provider_list="$detected_providers"; else provider_list=codex; skip_provider_configuration=true; fi ;;
  esac
fi

# An implicit provider is optional when its host is absent. Explicit selections
# still fail the host preflight below instead of silently skipping registration.
if [[ "$provider_explicit" == false && "$provider_list" == codex && "$skip_provider_configuration" == false ]] &&
   ! command -v codex >/dev/null 2>&1; then
  codex_extension_present=false
  for extension in "$HOME"/.vscode/extensions/openai.chatgpt-*; do
    [[ -d "$extension" ]] && { codex_extension_present=true; break; }
  done
  if ! "$codex_extension_present"; then skip_provider_configuration=true; fi
fi

case "$provider_scope" in global|workspace) ;; *) printf 'Unknown provider scope: %s\n' "$provider_scope" >&2; exit 2 ;; esac
old_ifs=$IFS; IFS=','
if [[ ",$provider_list," == *,claude-desktop,* && "$provider_scope" != global ]]; then printf "%s\n" "Claude Desktop requires global scope." >&2; exit 2; fi
for provider_id in $provider_list; do case "$provider_id" in codex|antigravity|claude|claude-desktop) ;; *) printf 'Unknown provider: %s\n' "$provider_id" >&2; exit 2 ;; esac; done
IFS=$old_ifs
# A skipped implicit provider contributes no skill roots. Explicit provider
# selection still requests skill mirroring even when MCP setup is skipped.
skill_providers="$provider_list"
if "$skip_provider_configuration" && ! "$provider_explicit"; then
  skill_providers=
fi
additional_skill_roots=()
codex_duplicate_root=""
if [[ "$skills_root_explicit" == false && "$provider_scope" == workspace && ",$skill_providers," == *,antigravity,* ]]; then
  skills_root="$workspace_root/.agents/skills"
fi
if [[ ",$skill_providers," == *,codex,* ]]; then
  codex_home_skills="$codex_home/skills"
  # Codex reads ~/.agents/skills itself, and $name loads nothing when two skills share that name. Its own folder is only for another skills root.
  if [[ "$skills_root" == "$HOME/.agents/skills" ]]; then codex_duplicate_root="$codex_home_skills"
  elif [[ "$skills_root" != "$codex_home_skills" ]]; then additional_skill_roots+=("$codex_home_skills"); fi
fi
if [[ "$provider_scope" == global && ",$skill_providers," == *,antigravity,* ]]; then
  antigravity_config_skills="$gemini_home/config/skills"
  antigravity_cli_skills="$gemini_home/antigravity-cli/skills"
  antigravity_ide_skills="$gemini_home/antigravity/skills"
  if [[ "$skills_root_explicit" == false && "$skill_providers" == antigravity ]]; then skills_root="$antigravity_config_skills"; fi
  [[ "$skills_root" == "$antigravity_config_skills" ]] || additional_skill_roots+=("$antigravity_config_skills")
  [[ "$skills_root" == "$antigravity_cli_skills" ]] || additional_skill_roots+=("$antigravity_cli_skills")
  [[ "$skills_root" == "$antigravity_ide_skills" ]] || additional_skill_roots+=("$antigravity_ide_skills")
fi
if [[ "$provider_scope" == global && ",$skill_providers," == *,claude,* ]]; then
  claude_skills="$claude_home/skills"
  [[ "$skills_root" == "$claude_skills" ]] || additional_skill_roots+=("$claude_skills")
elif [[ "$provider_scope" == workspace && ",$skill_providers," == *,claude,* ]]; then
  claude_skills="$workspace_root/.claude/skills"
  [[ "$skills_root" == "$claude_skills" ]] || additional_skill_roots+=("$claude_skills")
fi

  printf 'AFYX Engineering Kit v%s — Linux/macOS installer (Bash)\n' "$kit_pkg_version"

valid_manifest() { [[ -s "$1/SKILL.md" ]] && [[ "$(head -n 1 "$1/SKILL.md")" == '---' ]]; }
# One component truth: scripts/components.json, read through the shared library.
# shellcheck source=scripts/lib/afyx-components.sh
. "$PACKAGE_ROOT/scripts/lib/afyx-components.sh"
# shellcheck source=scripts/lib/afyx-skill-lifecycle.sh
. "$PACKAGE_ROOT/scripts/lib/afyx-skill-lifecycle.sh"
retired_component_error() {
  printf "Component '%s' is retired from Afyx Kit and remains externally/user managed; no changes were made.\n" "$1" >&2
  exit 2
}
if [[ -n "$preset" ]] && ! afyx_preset_valid "$preset"; then printf 'Unknown preset: %s\n' "$preset" >&2; exit 2; fi
if [[ -n "$custom_component_list" && "$preset" != custom ]]; then printf '%s\n' '--custom-component requires --preset custom.' >&2; exit 2; fi
if [[ -n "$preset" ]] && { ((component_action_count)) || [[ "$force" == true ]]; }; then
  printf '%s\n' 'A preset is immutable for one operation; do not combine it with --component or --force.' >&2; exit 2
fi
old_ifs=$IFS; IFS=';'
for custom_id in $custom_component_list; do
  case "$custom_id" in prompt-master|headroom) retired_component_error "$custom_id" ;; afyx-efficient-coding|afyx-odoo-engineering|efficient-coding|odoo-engineering|afyx-engineering-expert|afyx-ui-architect|afyx-graph|afyx-context|afyx-forge|afyx-usage-intelligence|codex-usage-tracking) ;; *) printf 'Unknown custom component: %s\n' "$custom_id" >&2; exit 2 ;; esac
done
IFS=$old_ifs
for specification in ${component_actions[@]+"${component_actions[@]}"}; do
  case "$specification" in *=*) component_id="${specification%%=*}" ;; *) continue ;; esac
  case "$component_id" in prompt-master|headroom) retired_component_error "$component_id" ;; esac
done
expected_kit_revision() {
  if command -v git >/dev/null 2>&1 && [[ -d "$PACKAGE_ROOT/.git" || -f "$PACKAGE_ROOT/.git" ]]; then
    git -C "$PACKAGE_ROOT" rev-parse HEAD 2>/dev/null || true
  elif [[ -f "$PACKAGE_ROOT/.afyx-source-revision" ]]; then
    tr -d '[:space:]' < "$PACKAGE_ROOT/.afyx-source-revision"
  fi
}
expected_runtime_revision() {
  local id="$1" kit_rev manifest rev
  kit_rev="$(expected_kit_revision)"
  if [[ "$id" == afyx-graph ]]; then
    manifest="$PACKAGE_ROOT/afyx-graph/engine/release/RELEASE-MANIFEST.json"
    if [[ -f "$manifest" ]]; then
      rev="$(sed -n 's/.*"source_revision"[[:space:]]*:[[:space:]]*"\([0-9a-f]\{40\}\)".*/\1/p' "$manifest" | head -n 1)"
      if [[ -n "$rev" ]] && { [[ ! -e "$PACKAGE_ROOT/.git" ]] || [[ "${AFYX_GRAPH_ACCEPT_LOCAL_CACHE:-}" == 1 ]] || [[ "$rev" == "$kit_rev" ]]; }; then
        printf '%s' "$rev"; return 0
      fi
    fi
  fi
  printf '%s' "$kit_rev"
}
component_state() {
  local id="$1" owner target expected_rev
  afyx_component_evaluate "$id"
  if [[ "$(afyx_component_field "$id" type)" == skill && "$AFYX_STATE" != 'NOT INSTALLED' ]]; then
    owner="$(afyx_component_field "$id" ownership)"; target="$(afyx_component_root "$id")"
    afyx_classify_skill "$target" "$id" "$owner"
    case "$AFYX_OWNERSHIP_STATE" in
      AFYX_OWNED_UNMODIFIED|EXTERNAL_UPSTREAM) ;;
      AFYX_OWNED_MODIFIED) AFYX_STATE=DRIFTED; AFYX_DETAIL='Afyx ownership verified but installed content was modified' ;;
      *) AFYX_STATE=UNKNOWN; AFYX_DETAIL="installed ownership is $AFYX_OWNERSHIP_STATE" ;;
    esac
  elif [[ "$(afyx_component_field "$id" type)" == runtime && "$AFYX_STATE" == HEALTHY ]]; then
    target="$(afyx_component_root "$id")"
    expected_rev="$(expected_runtime_revision "$id")"
    afyx_runtime_drift "$id" "$target" "$expected_rev"
  fi
  printf '%s' "$AFYX_STATE"
}
component_version() { afyx_component_evaluate "$1"; printf '%s' "$AFYX_VERSION"; }
run() { if "$dry_run"; then printf '+ '; printf '%q ' "$@"; printf '\n'; else "$@"; fi; }
interactive=false
if [[ -t 0 && -z "${CI:-}" ]] && ! "$dry_run"; then interactive=true; fi
if [[ -z "$preset" && "$component_action_count" -eq 0 && "$interactive" == false &&
      "$validate_only" == false && "$update_installed" == false && "$force" == false ]]; then
  preset=recommended
  implicit_preset=true
fi

available_version() {
  case "$1" in
    afyx-efficient-coding|efficient-coding) afyx_skill_version "$BUNDLED_EFFICIENT" ;;
    afyx-odoo-engineering|odoo-engineering) afyx_skill_version "$BUNDLED_ODOO" ;;
    afyx-engineering-expert) afyx_skill_version "$BUNDLED_EXPERT" ;;
    afyx-ui-architect) afyx_skill_version "$BUNDLED_UI_ARCHITECT" ;;
    afyx-graph) sed -n 's/.*"product_version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$PACKAGE_ROOT/afyx-graph/afyx-graph.json" ;;
    afyx-context) sed -n 's/.*"product_version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$PACKAGE_ROOT/afyx-context/afyx-context.json" ;;
    afyx-forge) sed -n 's/.*"product_version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$PACKAGE_ROOT/afyx-forge/afyx-forge.json" ;;
    *) printf '' ;;
  esac
}

version_lt() {
  awk -v left="$1" -v right="$2" 'BEGIN {
    split(left, l, "."); split(right, r, ".");
    for (i=1; i<=4; i++) { if ((l[i]+0) < (r[i]+0)) exit 0; if ((l[i]+0) > (r[i]+0)) exit 1 }
    exit 1
  }'
}

# A newer installed version is replaced only with --allow-downgrade or --force.
keeps_newer() {
  local label="$1" installed="$2" available="$3"
  if "$allow_downgrade" || "$force" || [[ -z "$installed" || -z "$available" ]]; then return 1; fi
  version_lt "$available" "$installed" || return 1
  printf '%s: kept %s, newer than %s in this package. Use --allow-downgrade to replace it.\n' "$label" "$installed" "$available" >&2
}

explicit_action() {
  local wanted="$1" specification id action
  for specification in ${component_actions[@]+"${component_actions[@]}"}; do
    case "$specification" in *=*) id="${specification%%=*}"; action="${specification#*=}" ;; *) printf 'Invalid --component value: %s\n' "$specification" >&2; return 2 ;; esac
    case "$id" in prompt-master|headroom) retired_component_error "$id" ;; afyx-efficient-coding|afyx-odoo-engineering|efficient-coding|odoo-engineering|afyx-engineering-expert|afyx-ui-architect|afyx-graph|afyx-context|afyx-forge|afyx-usage-intelligence|codex-usage-tracking) ;; *) printf 'Unknown selectable component: %s\n' "$id" >&2; return 2 ;; esac
    case "$action" in skip|install|update|repair|adopt) ;; *) printf 'Invalid action for %s: %s\n' "$id" "$action" >&2; return 2 ;; esac
    case "$id" in
      efficient-coding|odoo-engineering) id="afyx-$id" ;;
      codex-usage-tracking) id=afyx-usage-intelligence ;;
    esac
    [[ "$id" == "$wanted" ]] && { printf '%s' "$action"; return 0; }
  done
  return 1
}

component_action() {
  local id="$1" label="$2" state="$3" installed="$4" available action="" answer="" default=""
  if "$contract_plan_ready"; then
    local contract_decision
    for contract_decision in ${contract_plan_actions[@]+"${contract_plan_actions[@]}"}; do
      if [[ "${contract_decision%%=*}" == "$id" ]]; then printf '%s' "${contract_decision#*=}"; return; fi
    done
  fi
  available="$(available_version "$id")"
  if action="$(explicit_action "$id")"; then :
  elif "$implicit_preset" && [[ "$state" == DRIFTED && "$(afyx_component_field "$id" type)" == skill ]]; then
    # A default selection does not authorize discarding local skill edits.
    action=skip
  elif [[ -n "$preset" ]]; then
    afyx_control_classify "$id" "$state" "$preset" "$custom_component_list" "$provider_list"
    if [[ "$AFYX_DESIRED" != true || "$AFYX_DRIFT" == NOT_APPLICABLE ]]; then action=skip
    elif [[ "$AFYX_REPAIR" == BLOCKED ]]; then printf '%s drift is %s with actual ownership %s; automatic takeover is forbidden.\n' "$label" "$AFYX_DRIFT" "$AFYX_ACTUAL_OWNERSHIP" >&2; return 2
    elif [[ "$AFYX_REPAIR" == INSTALL ]]; then action=install
    elif [[ "$AFYX_REPAIR" == REPAIR ]]; then action=repair
    elif [[ "$state" == HEALTHY && -n "$available" && -n "$installed" ]]; then
      if version_lt "$installed" "$available"; then action=update
      elif version_lt "$available" "$installed"; then
        if "$allow_downgrade" || "$force"; then action=update; else action=skip; fi
      elif [[ "$AFYX_DRIFT" == IN_SYNC || "$installed" == "$available" ]]; then
        if "$force"; then action=update; else action=skip; fi
      else action=update; fi
    else action=skip; fi
  elif "$force"; then
    if [[ "$state" == UNKNOWN ]]; then printf '%s ownership is unknown; --force cannot take ownership.\n' "$label" >&2; return 2
    elif [[ "$state" == 'NOT INSTALLED' ]]; then action=install
    elif [[ "$state" == INCOMPLETE || "$state" == INVALID || "$state" == DRIFTED ]]; then action=repair
    else action=update; fi
  elif "$update_installed"; then
    if [[ "$state" == INCOMPLETE || "$state" == INVALID || "$state" == DRIFTED ]]; then action=repair
    elif [[ "$state" == HEALTHY && -n "$available" && -n "$installed" ]]; then
      if version_lt "$installed" "$available"; then action=update
      elif version_lt "$available" "$installed" && "$allow_downgrade"; then action=update
      else action=skip; fi
    else action=skip; fi
  elif ! "$interactive" || "$dry_run"; then action=skip
  elif [[ "$state" == 'NOT INSTALLED' ]]; then
    read -r -p "$label is not installed. installed=$installed available=$available [I] Install / [S] Skip [S]: " answer || answer=
    case "$answer" in [iI]|[iI][nN][sS][tT][aA][lL][lL]) action=install ;; *) action=skip ;; esac
  elif [[ "$state" == HEALTHY ]]; then
    default=S; [[ -n "$available" && -n "$installed" ]] && version_lt "$installed" "$available" && default=U
    read -r -p "$label is healthy. installed=$installed available=$available [U] Update / [S] Skip [$default]: " answer || answer=
    case "$answer" in [uU]|[uU][pP][dD][aA][tT][eE]) action=update ;; '') [[ "$default" == U ]] && action=update || action=skip ;; *) action=skip ;; esac
  elif [[ "$state" == INCOMPLETE || "$state" == INVALID || "$state" == DRIFTED ]]; then
    read -r -p "$label is $state [R] Repair / [S] Skip [S]: " answer || answer=
    case "$answer" in [rR]|[rR][eE][pP][aA][iI][rR]) action=repair ;; *) action=skip ;; esac
  else
    read -r -p "$label ownership/health is unknown. [A] Adopt verified legacy install / [S] Skip [S]: " answer || answer=
    case "$answer" in [aA]|[aA][dD][oO][pP][tT]) action=adopt ;; *) action=skip ;; esac
  fi
  # An older package also sees another source revision as drift. That alone does not authorize a downgrade.
  case "$action" in install|update|repair) if keeps_newer "$label" "$installed" "$available"; then action=skip; fi ;; esac
  case "$state:$action" in
    'NOT INSTALLED':install|'NOT INSTALLED':adopt|'NOT INSTALLED':skip|HEALTHY:update|HEALTHY:repair|HEALTHY:adopt|HEALTHY:skip|INCOMPLETE:repair|INCOMPLETE:skip|INVALID:repair|INVALID:skip|DRIFTED:repair|DRIFTED:skip|UNKNOWN:adopt|UNKNOWN:skip) ;;
    *) printf '%s state %s does not permit action %s.\n' "$label" "$state" "$action" >&2; return 2 ;;
  esac
  printf '%s' "$action"
}

replace_choice() {
  local label="$1" answer
  if "$force"; then printf Replace; return; fi
  if ! "$interactive"; then printf Skip; return; fi
  while :; do
    read -r -p "$label [S] Skip / [R] Replace [S]: " answer || answer=
    case "$answer" in ''|[sS]|[sS][kK][iI][pP]) printf Skip; return ;; [rR]|[rR][eE][pP][lL][aA][cC][eE]) printf Replace; return ;; esac
  done
}

install_choice() {
  local label="$1" answer
  if ! "$interactive"; then return 1; fi
  while :; do
    read -r -p "$label [Y/N] [N]: " answer || answer=
    case "$answer" in [yY]|[yY][eE][sS]) return 0 ;; ''|[nN]|[nN][oO]) return 1 ;; esac
  done
}

replacement_authorized() {
  local id="$1" specification
  "$force" && return 0
  if [[ -n "$preset" ]] && afyx_component_desired "$id" "$preset" "$custom_component_list" "$provider_list"; then return 0; fi
  for specification in ${component_actions[@]+"${component_actions[@]}"}; do
    [[ "$specification" == "$id="* && "$specification" != "$id=skip" ]] && return 0
  done
  return 1
}

safe_skill_install() {
  local component="$1" label="$2" source="$3" target="$4" replace="$5" target_skills_root="${6:-$skills_root}" parent stage version authorize=false
  local skills_root="$target_skills_root"
  if [[ -e "$target" && "$replace" != true ]]; then printf skipped; return; fi
  if [[ "$replace" == true ]] && keeps_newer "$label [$target_skills_root]" "$(afyx_skill_version "$target")" "$(afyx_skill_version "$source")"; then printf skipped; return; fi
  if "$dry_run"; then printf 'planned'; return; fi
  parent="$(dirname "$target")"; afyx_assert_skill_target "$target_skills_root" "$target" || return 1
  stage="$(mktemp -d "$parent/.skill-stage.XXXXXX")" || return 1
  if ! cp -a "$source/." "$stage/"; then rm -rf -- "$stage"; return 1; fi
  version="$(afyx_skill_version "$source")"
  replacement_authorized "$component" && authorize=true
  if ! afyx_promote_skill "$component" "$label" "$stage" "$target" afyx "$version" '' '' "$authorize"; then
    [[ -e "$stage" ]] && rm -rf -- "$stage"
    return 1
  fi
  if [[ "$replace" == true ]]; then printf replaced; else printf installed; fi
}

adopt_legacy_skill() {
  local component="$1" label="$2" target="$3" owner legacy_version legacy_digest repository revision provenance
  if [[ ! -e "$target" ]]; then
    local legacy_alias="${component#afyx-}"
    if [[ -e "$(dirname -- "$target")/$legacy_alias" ]]; then
      target="$(dirname -- "$target")/$legacy_alias"
      component="$legacy_alias"
    fi
  fi
  owner="$(afyx_component_field "$component" ownership)"
  [[ -n "$owner" ]] || owner="$(afyx_component_field "afyx-$component" ownership)"
  legacy_version="$(afyx_component_field "$component" legacy_version)"
  [[ -n "$legacy_version" ]] || legacy_version="$(afyx_component_field "afyx-$component" legacy_version)"
  legacy_digest="$(afyx_component_field "$component" legacy_content_digest_bash)"
  [[ -n "$legacy_digest" ]] || legacy_digest="$(afyx_component_field "afyx-$component" legacy_content_digest_bash)"
  repository="$(afyx_component_field "$component" source)"
  [[ -n "$repository" ]] || repository="$(afyx_component_field "afyx-$component" source)"
  revision="$(afyx_component_field "$component" source_revision)"
  [[ -n "$revision" ]] || revision="$(afyx_component_field "afyx-$component" source_revision)"
  afyx_classify_skill "$target" "$component" "$owner"
  if [[ "$AFYX_OWNERSHIP_STATE" == AFYX_OWNED_UNMODIFIED || "$AFYX_OWNERSHIP_STATE" == EXTERNAL_UPSTREAM ]]; then
    printf 'already adopted'; return 0
  fi
  afyx_legacy_skill_provenance "$target" "$component" "$owner" "$legacy_digest" "$legacy_version" "$repository" "$revision"
  provenance="$AFYX_LEGACY_PROVENANCE"
  [[ "$provenance" == MATCH ]] || { printf 'Refusing to adopt %s because legacy provenance is %s.\n' "$label" "$provenance" >&2; return 1; }
  if "$dry_run"; then printf 'planned adoption'; return 0; fi
  afyx_adopt_legacy_skill "$component" "$target" "$owner" "$legacy_version" "$legacy_digest" "$legacy_version" "$repository" "$revision"
}

valid_manifest "$BUNDLED_EFFICIENT" || { printf 'Bundled Efficient Coding is invalid.\n' >&2; exit 1; }
valid_manifest "$BUNDLED_ODOO" || { printf 'Bundled Odoo Engineering is invalid.\n' >&2; exit 1; }
valid_manifest "$BUNDLED_EXPERT" || { printf 'Bundled Afyx Engineering Expert is invalid.\n' >&2; exit 1; }
valid_manifest "$BUNDLED_UI_ARCHITECT" || { printf 'Bundled Afyx UI Architect invalid.\n' >&2; exit 1; }
[[ -s "$PACKAGE_ROOT/afyx-graph/afyx-graph.json" ]] || { printf 'Bundled Afyx Graph metadata is missing.\n' >&2; exit 1; }
[[ -s "$PACKAGE_ROOT/afyx-context/afyx-context.json" ]] || { printf 'Bundled Afyx Context metadata is missing.\n' >&2; exit 1; }
[[ -s "$PACKAGE_ROOT/afyx-forge/afyx-forge.json" ]] || { printf 'Bundled Afyx Forge metadata is missing.\n' >&2; exit 1; }

efficient_target="$skills_root/afyx-efficient-coding"
odoo_target="$skills_root/afyx-odoo-engineering"
expert_target="$skills_root/afyx-engineering-expert"
ui_architect_target="$skills_root/afyx-ui-architect"
efficient_state="$(component_state afyx-efficient-coding)"
odoo_state="$(component_state afyx-odoo-engineering)"
expert_state="$(component_state afyx-engineering-expert)"
ui_architect_state="$(component_state afyx-ui-architect)"
afyx_graph_state="$(component_state afyx-graph)"
afyx_context_state="$(component_state afyx-context)"
afyx_forge_state="$(component_state afyx-forge)"

printf '\nComponent Inventory\n'
printf 'Efficient Coding: %s; installed=%s; available=%s; ownership=afyx\n' "$efficient_state" "$(component_version afyx-efficient-coding)" "$(available_version afyx-efficient-coding)"
printf 'Odoo Engineering: %s; installed=%s; available=%s; ownership=afyx\n' "$odoo_state" "$(component_version afyx-odoo-engineering)" "$(available_version afyx-odoo-engineering)"
printf 'Afyx Engineering Expert: %s; installed=%s; available=%s; ownership=afyx\n' "$expert_state" "$(component_version afyx-engineering-expert)" "$(available_version afyx-engineering-expert)"
printf 'Afyx UI Architect: %s; installed=%s; available=%s; ownership=afyx\n' "$ui_architect_state" "$(component_version afyx-ui-architect)" "$(available_version afyx-ui-architect)"
printf 'Afyx Graph: %s; installed=%s; available=%s; ownership=afyx\n' "$afyx_graph_state" "$(component_version afyx-graph)" "$(available_version afyx-graph)"
printf 'Afyx Context Engine: %s; installed=%s; available=%s; ownership=afyx\n' "$afyx_context_state" "$(component_version afyx-context)" "$(available_version afyx-context)"
printf 'Afyx Forge Core: %s; installed=%s; available=%s; ownership=afyx\n' "$afyx_forge_state" "$(component_version afyx-forge)" "$(available_version afyx-forge)"
printf 'Usage Tracking: NOT INSTALLED (Windows-only runtime)\n'
if [[ -n "$preset" ]]; then
  printf '\nDesired State Plan: %s\n' "$(afyx_control_plan_identity "$preset" "$custom_component_list" "$provider_list")"
  for plan_id in $(afyx_component_ids); do
    plan_state="$(component_state "$plan_id")"
    afyx_control_classify "$plan_id" "$plan_state" "$preset" "$custom_component_list" "$provider_list"
    printf '%s: desired=%s; actual=%s; drift=%s; ownership=%s; repair=%s\n' "$plan_id" "$AFYX_DESIRED" "$plan_state" "$AFYX_DRIFT" "$AFYX_ACTUAL_OWNERSHIP" "$AFYX_REPAIR"
  done
fi
if ! "$skip_provider_configuration" && ! "$skip_graph_mcp" && [[ ",$provider_list," == *,claude-desktop,* ]]; then
  desktop_args=(--providers claude-desktop --scope global --workspace-root "$workspace_root" --node "$(command -v node)")
  desktop_install_root="${AFYX_INSTALL_ROOT:-$HOME/.afyx}"
  desktop_bridge_root="${AFYX_HOST_BRIDGE_RUNTIME_ROOT:-$desktop_install_root/host-bridge}"
  node "$PACKAGE_ROOT/scripts/afyx-provider-integration.mjs" "${desktop_args[@]}" --entry "$graph_root/current/lib/dist/bin/afyx-graph.js" || exit $?
  node "$PACKAGE_ROOT/scripts/afyx-provider-integration.mjs" "${desktop_args[@]}" --entry "$desktop_bridge_root/current/afyx-host-bridge.mjs" --install-root "$desktop_install_root" --server afyx_workflow --mode workflow || exit $?
fi
codex_cli_detected=false; command -v codex >/dev/null 2>&1 && codex_cli_detected=true
antigravity_detected=false; { command -v agy >/dev/null 2>&1 || command -v antigravity >/dev/null 2>&1; } && antigravity_detected=true
claude_cli_detected=false; command -v claude >/dev/null 2>&1 && claude_cli_detected=true
claude_vscode_detected=false
if command -v node >/dev/null 2>&1; then
  claude_host_json="$(node "$PACKAGE_ROOT/scripts/afyx-provider-inventory.mjs" --claude-host 2>/dev/null || true)"
  [[ "$claude_host_json" == *'"cliPresent":true'* ]] && claude_cli_detected=true
  [[ "$claude_host_json" == *'"configurationSupported":true'* ]] && claude_vscode_detected=true
else
  for extension in "$HOME"/.vscode/extensions/anthropic.claude-code-*; do [[ -d "$extension" ]] && { claude_vscode_detected=true; break; }; done
fi
vscode_extension_detected=false
for extension in "$HOME"/.vscode/extensions/openai.chatgpt-*; do [[ -d "$extension" ]] && { vscode_extension_detected=true; break; }; done

printf '\nProvider Plan\n'
if "$skip_provider_configuration"; then printf 'Provider configuration: skipped (requested or no implicit host)\n'; fi
old_ifs=$IFS; IFS=','
for provider_id in $provider_list; do
  if [[ "$provider_id" == codex ]]; then
    provider_name=Codex
    if "$codex_cli_detected" || "$vscode_extension_detected"; then provider_detected=true; else provider_detected=false; fi
    provider_path="$codex_home/config.toml"
  elif [[ "$provider_id" == antigravity ]]; then
    provider_name=Antigravity
    provider_detected="$antigravity_detected"
    [[ "$provider_scope" == workspace ]] && provider_path='UNSUPPORTED (Antigravity MCP requires global ~/.gemini/config/mcp_config.json)' || provider_path="$gemini_home/config/mcp_config.json"
  elif [[ "$provider_id" == claude ]]; then
    provider_name="Claude Code"
    if "$claude_cli_detected" || "$claude_vscode_detected"; then provider_detected=true; else provider_detected=false; fi
    if [[ "$provider_scope" == workspace ]]; then
      provider_path="$workspace_root/.mcp.json"
    else
      provider_path="${claude_config_dir:-$HOME}/.claude.json"
    fi
  fi
  printf '%s: detected=%s; scope=%s; planned-config=%s\n' "$provider_name" "$provider_detected" "$provider_scope" "$provider_path"
  if [[ "$provider_id" == antigravity ]]; then
    if [[ "$provider_scope" == workspace ]]; then provider_skills="$workspace_root/.agents/skills"; else provider_skills="$gemini_home/config/skills;$gemini_home/antigravity-cli/skills;$gemini_home/antigravity/skills"; fi
    printf 'Antigravity planned skills: %s\n' "$provider_skills"
  elif [[ "$provider_id" == claude ]]; then
    if [[ "$provider_scope" == workspace ]]; then provider_skills="$workspace_root/.claude/skills"; else provider_skills="$claude_home/skills"; fi
    printf 'Claude Code planned skills: %s\n' "$provider_skills"
  fi
done
IFS=$old_ifs
if ! "$validate_only" && ! "$plan_json" && ! "$skip_graph_mcp" && ! "$skip_provider_configuration" && [[ ",$provider_list," == *,antigravity,* && "$provider_scope" == workspace ]]; then
  printf 'PROVIDER_SCOPE_UNSUPPORTED: Antigravity MCP registration only supports global scope (~/.gemini/config/mcp_config.json); workspace MCP (.agents/mcp_config.json) is not discovered by Antigravity. Use --provider-scope global for Antigravity MCP, or --skip-graph-mcp for workspace-only skills.\n' >&2
  exit 1
fi
if ! "$skip_graph_mcp" && ! "$skip_provider_configuration" && [[ ",$provider_list," == *,antigravity,* ]] && command -v node >/dev/null 2>&1; then
  set +e
  preflight_json="$(node "$PACKAGE_ROOT/scripts/afyx-provider-integration.mjs" --providers antigravity --scope "$provider_scope" --workspace-root "$workspace_root" --gemini-home "$gemini_home" --node "$(command -v node)" --entry "$graph_root/current/lib/dist/bin/afyx-graph.js" 2>/dev/null)"; preflight_exit=$?
  set -e
  preflight_reason="$(printf '%s' "$preflight_json" | sed -n 's/.*"reason":"\([^"]*\)".*/\1/p')"
  if ((preflight_exit != 0)) && [[ "$preflight_reason" != GRAPH_RUNTIME_UNAVAILABLE && "$preflight_reason" != MCP_RUNTIME_UNAVAILABLE ]]; then
    printf 'Antigravity provider plan is blocked before mutation: %s\n' "$preflight_json" >&2
    exit 1
  fi
fi
if ! "$skip_graph_mcp" && ! "$skip_provider_configuration" && [[ ",$provider_list," == *,claude,* ]] && command -v node >/dev/null 2>&1; then
  set +e
  claude_cmd="$(command -v claude || true)"
  claude_pre_args=("$PACKAGE_ROOT/scripts/afyx-provider-integration.mjs" --providers claude --scope "$provider_scope" --workspace-root "$workspace_root" --node "$(command -v node)" --entry "$graph_root/current/lib/dist/bin/afyx-graph.js")
  if [[ -n "$claude_cmd" ]]; then claude_pre_args+=(--claude "$claude_cmd"); elif "$claude_vscode_detected"; then claude_pre_args+=(--claude-extension); fi
  [[ -n "$claude_config_dir" ]] && claude_pre_args+=(--claude-config-dir "$claude_config_dir")
  if "$portable_workspace" && [[ "$provider_scope" == workspace ]]; then claude_pre_args+=(--portable-workspace); fi
  preflight_json="$(node ${claude_pre_args[@]+"${claude_pre_args[@]}"} 2>/dev/null)"; preflight_exit=$?
  set -e
  preflight_reason="$(printf '%s' "$preflight_json" | sed -n 's/.*"reason":"\([^"]*\)".*/\1/p')"
  if ((preflight_exit != 0)) && [[ "$preflight_reason" != GRAPH_RUNTIME_UNAVAILABLE && "$preflight_reason" != MCP_RUNTIME_UNAVAILABLE ]]; then
    printf 'Claude Code provider plan is blocked before mutation: %s\n' "$preflight_json" >&2
    exit 1
  fi
fi

printf '\nPrerequisite Inventory\n'
printf '[REQUIRED] OS/architecture: %s / %s\n' "$(uname -s)" "$(uname -m)"
printf '[REQUIRED] Platform shell: Bash %s\n' "$BASH_VERSION"
if command -v git >/dev/null 2>&1; then printf '[REQUIRED] Git: %s\n' "$(git --version)"; else printf '[REQUIRED] Git: MISSING — install Git with the documented OS package manager\n'; fi
codex_label='Codex host [OPTIONAL / NOT_SELECTED]'
antigravity_label='Antigravity host [OPTIONAL / NOT_SELECTED]'
claude_label='Claude Code host [OPTIONAL / NOT_SELECTED]'
if ! "$skip_provider_configuration"; then
  [[ ",$provider_list," == *,codex,* ]] && codex_label='Codex host [REQUIRED]'
  [[ ",$provider_list," == *,antigravity,* ]] && antigravity_label='Antigravity host [REQUIRED]'
  [[ ",$provider_list," == *,claude,* ]] && claude_label='Claude Code host [REQUIRED]'
fi
if "$codex_cli_detected" || "$vscode_extension_detected"; then printf '%s: detected\n' "$codex_label"; else printf '%s: not detected\n' "$codex_label"; fi
if "$antigravity_detected"; then printf '%s: detected\n' "$antigravity_label"; else printf '%s: not detected\n' "$antigravity_label"; fi
if "$claude_cli_detected"; then printf '%s: detected (CLI)\n' "$claude_label"; elif "$claude_vscode_detected"; then printf '%s: detected (VS Code extension)\n' "$claude_label"; else printf '%s: not detected\n' "$claude_label"; fi
if command -v node >/dev/null 2>&1; then printf '[COMPONENT_REQUIRED:Afyx Graph] Node.js >=22.13.0: %s\n' "$(node --version)"; else printf '[COMPONENT_REQUIRED:Afyx Graph] Node.js >=22.13.0: MISSING — install from https://nodejs.org/\n'; fi
if command -v npm >/dev/null 2>&1; then printf '[BUILD_ONLY:Afyx Graph] npm: %s\n' "$(npm --version)"; else printf '[BUILD_ONLY:Afyx Graph] npm: MISSING — needed only for automatic local fallback\n'; fi
printf '[COMPONENT_REQUIRED:Afyx Graph] Archive/checksum: tar + SHA-256 tool required\n'
if [ -e "$PACKAGE_ROOT/.git" ] && command -v git >/dev/null 2>&1 && git -C "$PACKAGE_ROOT" rev-parse --is-inside-work-tree >/dev/null 2>&1; then
  graph_channel="$(sed -n 's/^[[:space:]]*"releaseChannel"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$PACKAGE_ROOT/afyx-graph/engine/scripts/distribution-product.json" | head -n 1)"
  printf 'Source: branch=%s; commit=%s; channel=%s\n' "$(git -C "$PACKAGE_ROOT" branch --show-current)" "$(git -C "$PACKAGE_ROOT" rev-parse HEAD)" "$graph_channel"
fi

if "$validate_only"; then
  graph_version="$(sed -n 's/.*"product_version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' "$PACKAGE_ROOT/afyx-graph/afyx-graph.json")"
  printf 'BundledEfficientCoding: true\nInstalledEfficientCoding: %s\nEfficientCodingState: %s\nEfficientCodingVersion: %s\n' "$([[ "$efficient_state" == HEALTHY ]] && echo true || echo false)" "$efficient_state" "$(component_version afyx-efficient-coding)"
  printf 'BundledOdooEngineering: true\nInstalledOdooEngineering: %s\nOdooEngineeringState: %s\nOdooEngineeringVersion: %s\n' "$([[ "$odoo_state" == HEALTHY ]] && echo true || echo false)" "$odoo_state" "$(component_version afyx-odoo-engineering)"
  printf 'BundledAfyxEngineeringExpert: true\nInstalledAfyxEngineeringExpert: %s\nAfyxEngineeringExpertState: %s\nAfyxEngineeringExpertVersion: %s\n' "$([[ "$expert_state" == HEALTHY ]] && echo true || echo false)" "$expert_state" "$(component_version afyx-engineering-expert)"
  printf 'BundledAfyxUiArchitect: true\nInstalledAfyxUiArchitect: %s\nAfyxUiArchitectState: %s\nAfyxUiArchitectVersion: %s\n' "$([[ "$ui_architect_state" == HEALTHY ]] && echo true || echo false)" "$ui_architect_state" "$(component_version afyx-ui-architect)"
  printf 'BundledAfyxGraphSource: true\nInstalledAfyxGraph: %s\nAfyxGraphState: %s\nAfyxGraphVersion: %s\n' "$([[ "$afyx_graph_state" == HEALTHY ]] && echo true || echo false)" "$afyx_graph_state" "$graph_version"
  context_version="$(available_version afyx-context)"
  printf 'BundledAfyxContextSource: true\nInstalledAfyxContext: %s\nAfyxContextState: %s\nAfyxContextVersion: %s\nAfyxContextRuntimeRoot: %s\n' "$([[ "$afyx_context_state" == HEALTHY ]] && echo true || echo false)" "$afyx_context_state" "$context_version" "$context_root"
  forge_version="$(available_version afyx-forge)"
  printf 'BundledAfyxForgeSource: true\nInstalledAfyxForge: %s\nAfyxForgeState: %s\nAfyxForgeVersion: %s\nAfyxForgeRuntimeRoot: %s\n' "$([[ "$afyx_forge_state" == HEALTHY ]] && echo true || echo false)" "$afyx_forge_state" "$forge_version" "$forge_root"
  printf 'InstalledUsageTracker: false\nUsageTrackerState: NOT INSTALLED\nCodexCliDetected: %s\nVsCodeExtensionDetected: %s\n' "$codex_cli_detected" "$vscode_extension_detected"
  exit 0
fi

if "$plan_json" || [[ -n "$expected_plan" ]]; then
  command -v node >/dev/null 2>&1 || { printf 'Node.js is required for structured planning.\n' >&2; exit 1; }
  contract_args=(plan-rows "$preset" "$provider_list" "$provider_scope" "$([[ "$skip_provider_configuration" == true ]] && printf false || printf true)" "$workspace_root" "$PACKAGE_ROOT" "$(afyx_platform)" "$expected_plan")
  command -v git >/dev/null 2>&1 || contract_args+=(--block 'Git is required by the installer.')
  if ! "$skip_provider_configuration"; then
    if [[ ",$provider_list," == *,codex,* ]] && ! "$codex_cli_detected" && ! "$vscode_extension_detected"; then contract_args+=(--block 'Selected Codex host is unavailable.'); fi
    if [[ ",$provider_list," == *,antigravity,* ]] && ! "$antigravity_detected"; then contract_args+=(--block 'Selected Antigravity host is unavailable.'); fi
    if [[ ",$provider_list," == *,antigravity,* && "$provider_scope" == workspace ]] && ! "$skip_graph_mcp"; then contract_args+=(--block 'PROVIDER_SCOPE_UNSUPPORTED: Antigravity MCP registration only supports global scope (~/.gemini/config/mcp_config.json).'); fi
    if [[ ",$provider_list," == *,claude,* ]] && ! "$claude_cli_detected" && ! "$claude_vscode_detected"; then contract_args+=(--block 'Selected Claude Code host is unavailable.'); fi
  fi
  for plan_id in $(afyx_component_ids); do
    plan_state="$(component_state "$plan_id")"
    afyx_component_evaluate "$plan_id"
    plan_detail="$AFYX_DETAIL"; plan_version="$AFYX_VERSION"
    afyx_control_classify "$plan_id" "$plan_state" "$preset" "$custom_component_list" "$provider_list"
    plan_desired="$AFYX_DESIRED"; plan_ownership="$AFYX_ACTUAL_OWNERSHIP"
    plan_compatibility=SUPPORTED
    [[ "$AFYX_DRIFT" == NOT_APPLICABLE ]] && plan_compatibility='NOT SUPPORTED'
    if [[ "$AFYX_REPAIR" == BLOCKED ]]; then plan_action=blocked
    else plan_action="$(component_action "$plan_id" "$(afyx_component_field "$plan_id" name)" "$plan_state" "$plan_version")"; fi
    contract_plan_actions+=("$plan_id=$plan_action")
    if [[ "$plan_id" == afyx-graph && "$plan_action" != skip && "$plan_action" != blocked ]] && ! afyx_graph_node_supported "$(node --version 2>/dev/null || true)"; then contract_args+=(--block "Afyx Graph requires $AFYX_GRAPH_NODE_REQUIREMENT."); fi
    contract_args+=(--component "$plan_id" "$(afyx_component_field "$plan_id" name)" "$(afyx_component_field "$plan_id" type)" "$plan_state" "$plan_desired" "$plan_action" "$(afyx_component_root "$plan_id")" "$plan_ownership" "$plan_version" "$(available_version "$plan_id")" "$plan_compatibility" "$plan_detail")
  done
  for plan_root in "$skills_root" ${additional_skill_roots[@]+"${additional_skill_roots[@]}"}; do
    for plan_id in $(afyx_component_ids); do
      afyx_component_desired "$plan_id" "$preset" "$custom_component_list" "$provider_list" || continue
      if [[ "$(afyx_component_field "$plan_id" type)" == skill ]] ||
         { ! "$skip_provider_configuration" && [[ "$plan_id" == afyx-context || "$plan_id" == afyx-forge ]]; }; then
        contract_args+=(--extra-target "$plan_id" skill "$plan_root/$plan_id")
      fi
    done
  done
  if ! "$skip_provider_configuration"; then
    [[ ",$provider_list," != *,codex,* ]] || contract_args+=(--config "$codex_home/config.toml")
    if [[ ",$provider_list," == *,antigravity,* && "$provider_scope" == global ]]; then
      contract_args+=(--config "$gemini_home/config/mcp_config.json")
    fi
    if [[ ",$provider_list," == *,claude,* ]]; then
      if [[ "$provider_scope" == workspace ]]; then contract_args+=(--config "$workspace_root/.mcp.json")
      else contract_args+=(--config "${claude_config_dir:-$HOME}/.claude.json"); fi
    fi
  fi
  contract_output="$(node "$PACKAGE_ROOT/scripts/afyx-install-contract.mjs" ${contract_args[@]+"${contract_args[@]}"})" || exit $?
  if "$plan_json"; then printf '%s\n' "$contract_output"; exit 0; fi
  contract_plan_ready=true
fi

if [[ -n "$preset" ]]; then
  blocked_plan=
  for plan_id in $(afyx_component_ids); do
    plan_state="$(component_state "$plan_id")"
    afyx_control_classify "$plan_id" "$plan_state" "$preset" "$custom_component_list" "$provider_list"
    if [[ "$AFYX_DESIRED" == true && "$AFYX_REPAIR" == BLOCKED ]]; then
      blocked_plan="${blocked_plan:+$blocked_plan, }$plan_id:$AFYX_DRIFT:$AFYX_ACTUAL_OWNERSHIP"
    fi
  done
  [[ -z "$blocked_plan" ]] || { printf 'Desired-state plan is blocked before mutation: %s\n' "$blocked_plan" >&2; exit 1; }
fi

if ! "$skip_provider_configuration" && [[ ",$provider_list," == *,codex,* ]] && ! "$codex_cli_detected" && ! "$vscode_extension_detected"; then printf 'Selected Codex provider host was not detected.\n' >&2; exit 1; fi
if ! "$skip_provider_configuration" && [[ ",$provider_list," == *,antigravity,* ]] && ! "$antigravity_detected"; then printf 'Selected Antigravity provider host was not detected.\n' >&2; exit 1; fi
if ! "$skip_provider_configuration" && [[ ",$provider_list," == *,claude,* ]] && ! "$claude_cli_detected" && ! "$claude_vscode_detected"; then printf 'Selected Claude Code provider host was not detected.\n' >&2; exit 1; fi
command -v git >/dev/null 2>&1 || { printf 'Git is required for Afyx source validation and lifecycle updates.\n' >&2; exit 1; }
efficient_action="$(component_action afyx-efficient-coding 'Afyx Efficient Coding' "$efficient_state" "$(component_version afyx-efficient-coding)")"
odoo_action="$(component_action afyx-odoo-engineering 'Afyx Odoo Engineering' "$odoo_state" "$(component_version afyx-odoo-engineering)")"
expert_action="$(component_action afyx-engineering-expert 'Afyx Engineering Expert' "$expert_state" "$(component_version afyx-engineering-expert)")"
ui_architect_action="$(component_action afyx-ui-architect 'Afyx UI Architect' "$ui_architect_state" "$(component_version afyx-ui-architect)")"
graph_action="$(component_action afyx-graph 'Afyx Graph' "$afyx_graph_state" "$(component_version afyx-graph)")"
if [[ "$graph_action" != skip ]] && ! afyx_graph_node_supported "$(node --version 2>/dev/null || true)"; then
  printf 'REQUIRED: Afyx Graph requires %s; found %s. Nothing was changed. Install it from https://nodejs.org/, or choose a selection without Graph, such as --preset minimal.\n' "$AFYX_GRAPH_NODE_REQUIREMENT" "$(node --version 2>/dev/null || printf none)" >&2
  exit 1
fi
for additional_root in ${additional_skill_roots[@]+"${additional_skill_roots[@]}"}; do
  for skill_spec in "afyx-efficient-coding|$efficient_action" "afyx-odoo-engineering|$odoo_action" "afyx-engineering-expert|$expert_action" "afyx-ui-architect|$ui_architect_action"; do
    skill_id="${skill_spec%%|*}"; skill_action="${skill_spec#*|}"
    if ! "$implicit_preset" && [[ -n "$preset" ]] && afyx_component_desired "$skill_id" "$preset" "$custom_component_list" "$provider_list"; then skill_action=install; fi
    [[ "$skill_action" != skip && "$skill_action" != adopt ]] || continue
    target="$additional_root/$skill_id"
    afyx_classify_skill "$target" "$skill_id" afyx
    case "$AFYX_OWNERSHIP_STATE" in NOT_INSTALLED|AFYX_OWNED_UNMODIFIED|AFYX_OWNED_MODIFIED) ;; *) printf 'Provider skill plan is blocked at %s because ownership is %s.\n' "$target" "$AFYX_OWNERSHIP_STATE" >&2; exit 1 ;; esac
  done
done
if [[ -n "$expected_plan" ]]; then
  node "$PACKAGE_ROOT/scripts/afyx-install-contract.mjs" ${contract_args[@]+"${contract_args[@]}"} >/dev/null || exit $?
fi
if ! "$dry_run"; then
  target_migration_roots=("$skills_root" ${additional_skill_roots[@]+"${additional_skill_roots[@]}"})
  AFYX_MIGRATE_EXCLUDE=""
  [[ "$efficient_action" == adopt ]] && AFYX_MIGRATE_EXCLUDE+=" efficient-coding afyx-efficient-coding "
  [[ "$odoo_action" == adopt ]] && AFYX_MIGRATE_EXCLUDE+=" odoo-engineering afyx-odoo-engineering "
  export AFYX_MIGRATE_EXCLUDE
  afyx_migrate_legacy_skills ${target_migration_roots[@]+"${target_migration_roots[@]}"}
fi
# Each component is replaced or restored as a whole; the ones before a failure stay installed, so name them and the way on.
report_incomplete() {
  local code=$? entry finished=""
  ((code != 0)) && ! "$dry_run" || return 0
  for entry in "Afyx Efficient Coding=${efficient_result:-skipped}" "Afyx Odoo Engineering=${odoo_result:-skipped}" "Afyx Engineering Expert=${expert_result:-skipped}" "Afyx UI Architect=${ui_architect_result:-skipped}" "Afyx Graph=${graph_result:-skipped}" "Afyx Context Engine=${context_result:-skipped}" "Afyx Forge Core=${forge_result:-skipped}"; do
    case "${entry#*=}" in skipped|current|'') ;; *) finished="${finished:+$finished, }${entry%%=*}" ;; esac
  done
  [[ -z "$finished" ]] || printf "[WARNING] Installation is incomplete - finished before the failure and kept: %s. Fix the cause, then run the same command again; it continues with the rest. If you chose single components, leave out the finished ones. 'verify' shows the current state.\n" "$finished" >&2
}
trap report_incomplete EXIT
run mkdir -p "$skills_root"
efficient_result=skipped
odoo_result=skipped
expert_result=skipped
ui_architect_result=skipped
if [[ "$efficient_action" == adopt ]]; then efficient_result="$(adopt_legacy_skill afyx-efficient-coding 'Afyx Efficient Coding' "$efficient_target")"
elif [[ "$efficient_action" != skip ]]; then efficient_result="$(afyx_run_install_operation afyx-efficient-coding install "Installing afyx-efficient-coding" safe_skill_install afyx-efficient-coding 'Afyx Efficient Coding' "$BUNDLED_EFFICIENT" "$efficient_target" "$([[ "$efficient_action" == install ]] && printf false || printf true)")"; fi
if [[ "$odoo_action" == adopt ]]; then odoo_result="$(adopt_legacy_skill afyx-odoo-engineering 'Afyx Odoo Engineering' "$odoo_target")"
elif [[ "$odoo_action" != skip ]]; then odoo_result="$(afyx_run_install_operation afyx-odoo-engineering install "Installing afyx-odoo-engineering" safe_skill_install afyx-odoo-engineering 'Afyx Odoo Engineering' "$BUNDLED_ODOO" "$odoo_target" "$([[ "$odoo_action" == install ]] && printf false || printf true)")"; fi
if [[ "$expert_action" == adopt ]]; then
  printf 'Afyx Engineering Expert has no trusted legacy provenance and cannot be adopted.\n' >&2
  exit 1
elif [[ "$expert_action" != skip ]]; then expert_result="$(afyx_run_install_operation afyx-engineering-expert install "Installing afyx-engineering-expert" safe_skill_install afyx-engineering-expert 'Afyx Engineering Expert' "$BUNDLED_EXPERT" "$expert_target" "$([[ "$expert_action" == install ]] && printf false || printf true)")"; fi
if [[ "$ui_architect_action" == adopt ]]; then printf 'Afyx UI Architect has no trusted legacy provenance and cannot be adopted.\n' >&2; exit 1; elif [[ "$ui_architect_action" != skip ]]; then ui_architect_result="$(afyx_run_install_operation afyx-ui-architect install "Installing afyx-ui-architect" safe_skill_install afyx-ui-architect 'Afyx UI Architect' "$BUNDLED_UI_ARCHITECT" "$ui_architect_target" "$([[ "$ui_architect_action" == install ]] && printf false || printf true)")"; fi

replicate_provider_skill() {
  local id="$1" label="$2" source="$3" action="$4" root target replace result
  if ! "$implicit_preset" && [[ -n "$preset" ]] && afyx_component_desired "$id" "$preset" "$custom_component_list" "$provider_list"; then action=install; fi
  [[ "$action" != skip && "$action" != adopt ]] || return 0
  for root in ${additional_skill_roots[@]+"${additional_skill_roots[@]}"}; do
    target="$root/$id"
    afyx_classify_skill "$target" "$id" afyx
    case "$AFYX_OWNERSHIP_STATE" in
      NOT_INSTALLED) replace=false ;;
      AFYX_OWNED_UNMODIFIED)
        if [[ "$(afyx_skill_version "$target")" == "$(afyx_skill_version "$source")" ]]; then printf '%s [%s]: skipped\n' "$label" "$root"; continue; fi
        replace=true
        ;;
      AFYX_OWNED_MODIFIED)
        if "$implicit_preset"; then printf '%s [%s]: modified content preserved; explicit repair required\n' "$label" "$root"; continue; fi
        replace=true ;;
      *) printf 'Refusing to replace %s at provider skill root %s because ownership is %s.\n' "$label" "$root" "$AFYX_OWNERSHIP_STATE" >&2; exit 1 ;;
    esac
    result="$(afyx_run_install_operation "$id" install "Installing $label for provider" safe_skill_install "$id" "$label" "$source" "$target" "$replace" "$root")"
    printf '%s [%s]: %s\n' "$label" "$root" "$result"
  done
}
replicate_provider_skill afyx-efficient-coding 'Afyx Efficient Coding' "$BUNDLED_EFFICIENT" "$efficient_action"
replicate_provider_skill afyx-odoo-engineering 'Afyx Odoo Engineering' "$BUNDLED_ODOO" "$odoo_action"
replicate_provider_skill afyx-engineering-expert 'Afyx Engineering Expert' "$BUNDLED_EXPERT" "$expert_action"
replicate_provider_skill afyx-ui-architect 'Afyx UI Architect' "$BUNDLED_UI_ARCHITECT" "$ui_architect_action"

graph_result=skipped
if [[ "$graph_action" != skip ]]; then
  graph_args=()
  [[ "$graph_action" == update ]] && graph_args+=(--update)
  [[ "$graph_action" == repair ]] && graph_args+=(--replace)
  "$offline" && graph_args+=(--offline)
  "$no_build_fallback" && graph_args+=(--no-build-fallback)
  "$allow_dirty_source" && graph_args+=(--allow-dirty-source)
  if "$skip_graph_mcp" || "$skip_provider_configuration" || [[ ",$provider_list," != *,codex,* ]]; then graph_args+=(--skip-mcp); else graph_args+=(--configure-mcp); fi
  "$dry_run" && graph_args+=(--validate-only)
  afyx_run_install_operation afyx-graph "$graph_action" 'Preparing Afyx Graph runtime' bash "$PACKAGE_ROOT/scripts/install-afyx-graph.sh" ${graph_args[@]+"${graph_args[@]}"}
  graph_result="$graph_action"
elif [[ "$afyx_graph_state" == HEALTHY ]] && ! "$skip_graph_mcp" &&
  ! "$skip_provider_configuration" && [[ ",$provider_list," == *,codex,* ]] &&
  [[ "$(explicit_action afyx-graph || true)" != skip ]] &&
  afyx_component_desired afyx-graph "$preset" "$custom_component_list" "$provider_list"; then
  if "$dry_run"; then
    printf 'Dry-run: would verify and register the existing Afyx Graph MCP runtime.\n'
  else
    afyx_run_install_operation afyx-graph configure 'Verifying Afyx Graph MCP registration' \
      bash "$PACKAGE_ROOT/scripts/install-afyx-graph.sh" --configure-mcp
  fi
fi

if ! "$skip_graph_mcp" && ! "$skip_provider_configuration" && [[ ",$provider_list," == *,antigravity,* ]]; then
  node_cmd="$(command -v node || command -v node.exe || true)"
  if "$dry_run"; then printf 'Dry-run: would configure Antigravity MCP at %s scope.\n' "$provider_scope"
  elif [[ -z "$node_cmd" ]]; then printf 'Node.js is required for Antigravity provider configuration.\n' >&2; exit 1
  elif [[ -f "$graph_root/current/lib/dist/bin/afyx-graph.js" ]]; then
    provider_args=("$PACKAGE_ROOT/scripts/afyx-provider-integration.mjs" --providers antigravity --scope "$provider_scope" --workspace-root "$workspace_root" --gemini-home "$gemini_home" --node "$node_cmd" --entry "$graph_root/current/lib/dist/bin/afyx-graph.js")
    provider_json="$("$node_cmd" ${provider_args[@]+"${provider_args[@]}"} --apply)" || { printf 'Antigravity provider configuration failed: %s\n' "$provider_json" >&2; exit 1; }
    printf 'Antigravity provider: %s\n' "$(printf '%s' "$provider_json" | sed -n 's/.*"status":"\([^"]*\)".*/\1/p')"
  elif [[ "$graph_action" != skip ]]; then printf 'Installed Graph entry is unavailable for Antigravity configuration.\n' >&2; exit 1
  fi
fi

if ! "$skip_graph_mcp" && ! "$skip_provider_configuration" && [[ ",$provider_list," == *,claude,* ]]; then
  node_cmd="$(command -v node || command -v node.exe || true)"
  if "$dry_run"; then printf 'Dry-run: would configure Claude Code MCP at %s scope.\n' "$provider_scope"
  elif [[ -z "$node_cmd" ]]; then printf 'Node.js is required for Claude Code provider configuration.\n' >&2; exit 1
  elif [[ -f "$graph_root/current/lib/dist/bin/afyx-graph.js" ]]; then
    claude_cmd="$(command -v claude || true)"
    claude_args=("$PACKAGE_ROOT/scripts/afyx-provider-integration.mjs" --providers claude --scope "$provider_scope" --workspace-root "$workspace_root" --node "$node_cmd" --entry "$graph_root/current/lib/dist/bin/afyx-graph.js")
    if [[ -n "$claude_cmd" ]]; then claude_args+=(--claude "$claude_cmd"); elif "$claude_vscode_detected"; then claude_args+=(--claude-extension); fi
    if "$portable_workspace" && [[ "$provider_scope" == workspace ]]; then claude_args+=(--portable-workspace); fi
    [[ -n "$claude_config_dir" ]] && claude_args+=(--claude-config-dir "$claude_config_dir")
    provider_json="$("$node_cmd" ${claude_args[@]+"${claude_args[@]}"} --apply)" || { printf 'Claude Code provider configuration failed: %s\n' "$provider_json" >&2; exit 1; }
    printf 'Claude Code provider: %s\n' "$(printf '%s' "$provider_json" | sed -n 's/.*"status":"\([^"]*\)".*/\1/p')"
    if [[ "$provider_json" == *'"status":"CONFIGURED_ACTION_REQUIRED"'* ]]; then
      printf 'Claude Code MCP needs a follow-up action: %s\n' "$(printf '%s' "$provider_json" | sed -n 's/.*"detail":"\([^"]*\)".*/\1/p')" >&2
    fi
  elif [[ "$graph_action" != skip ]]; then printf 'Installed Graph entry is unavailable for Claude Code configuration.\n' >&2; exit 1
  fi
fi

if ! "$skip_provider_configuration" && ! "$skip_graph_mcp"; then
  # Codex and Antigravity currently support native global MCP configuration.
  workflow_providers=()
  workflow_count=0
  if [[ ",$provider_list," == *,claude,* ]]; then workflow_providers+=(claude); workflow_count=1; fi
  if [[ "$provider_scope" == global ]]; then
    for workflow_provider in codex antigravity claude-desktop; do
      if [[ ",$provider_list," == *,"$workflow_provider",* ]]; then
        workflow_providers+=("$workflow_provider")
        workflow_count=$((workflow_count + 1))
      fi
    done
  fi
  if ((workflow_count > 0)); then
    if "$dry_run"; then
      printf 'Dry-run: would install host bridge and configure workflow MCP for %s.\n' "${workflow_providers[*]}"
    else
      node_cmd="$(command -v node || command -v node.exe || true)"
      [[ -n "$node_cmd" ]] || { printf 'Node.js is required for workflow MCP configuration.\n' >&2; exit 1; }
      install_root="${AFYX_INSTALL_ROOT:-$HOME/.afyx}"
      bridge_root="${AFYX_HOST_BRIDGE_RUNTIME_ROOT:-$install_root/host-bridge}"
      source_revision="$(cat "$PACKAGE_ROOT/.afyx-source-revision" 2>/dev/null || true)"
      if [[ -e "$PACKAGE_ROOT/.git" ]]; then
        source_revision="$(git -C "$PACKAGE_ROOT" rev-parse HEAD)"
      fi
      [[ "$source_revision" =~ ^[0-9a-f]{40}$ ]] || source_revision=UNKNOWN
      if [[ ",$provider_list," == *,claude-desktop,* && -f "$graph_root/current/lib/dist/bin/afyx-graph.js" ]]; then
        "$node_cmd" "$PACKAGE_ROOT/scripts/afyx-provider-integration.mjs" "${desktop_args[@]}" --entry "$graph_root/current/lib/dist/bin/afyx-graph.js" --apply || exit $?
      fi
      "$node_cmd" "$PACKAGE_ROOT/scripts/afyx-host-bridge-lifecycle.mjs" --install --source-root "$PACKAGE_ROOT/scripts" --runtime-root "$bridge_root" --source-revision "$source_revision" || exit $?
      workflow_list="$(IFS=','; printf '%s' "${workflow_providers[*]}")"
      workflow_args=("$PACKAGE_ROOT/scripts/afyx-provider-integration.mjs" --providers "$workflow_list" --scope "$provider_scope" --workspace-root "$workspace_root" --gemini-home "$gemini_home" --codex-home "$codex_home" --node "$node_cmd" --entry "$bridge_root/current/afyx-host-bridge.mjs" --install-root "$install_root" --server afyx_workflow --mode workflow --tool afyx_workflow --authorize 'afyx-graph,afyx-context')
      command -v codex >/dev/null 2>&1 && workflow_args+=(--codex "$(command -v codex)")
      if command -v claude >/dev/null 2>&1; then workflow_args+=(--claude "$(command -v claude)")
      elif "$claude_vscode_detected"; then workflow_args+=(--claude-extension); fi
      [[ -n "$claude_config_dir" ]] && workflow_args+=(--claude-config-dir "$claude_config_dir")
      if "$portable_workspace" && [[ "$provider_scope" == workspace ]]; then workflow_args+=(--portable-workspace); fi
      workflow_json="$("$node_cmd" "${workflow_args[@]}" --apply)" || { printf 'Workflow MCP configuration failed: %s\n' "$workflow_json" >&2; exit 1; }
      printf 'Workflow MCP: %s\n' "$workflow_json"
    fi
  fi
fi
context_result=skipped
context_action="$(component_action afyx-context 'Afyx Context Engine' "$afyx_context_state" "$(component_version afyx-context)")"
if [[ "$context_action" != skip ]]; then
  context_args=(--runtime-root "$context_root")
  [[ "$context_action" == update ]] && context_args+=(--update)
  [[ "$context_action" == repair ]] && context_args+=(--repair)
  "$dry_run" && context_args+=(--validate-only)
  afyx_run_install_operation afyx-context "$context_action" 'Preparing Afyx Context runtime' bash "$PACKAGE_ROOT/scripts/install-afyx-context.sh" ${context_args[@]+"${context_args[@]}"}
  context_result="$context_action"
fi

# Provider companion: visible on installed supported skill surfaces and invoked
# only when Context optimization is useful. This does not intercept Graph MCP.
context_companion_desired=false
if [[ "$skip_provider_configuration" == false && "${AFYX_CONTEXT_OPT_IN:-}" != 0 ]]; then
  if [[ -n "$preset" ]]; then
    afyx_component_desired afyx-context "$preset" "$custom_component_list" "$provider_list" && context_companion_desired=true
  elif [[ "$context_action" != skip ]]; then context_companion_desired=true; fi
fi
if "$context_companion_desired" && { [[ "$context_action" != skip ]] || [[ "$afyx_context_state" == HEALTHY ]]; }; then
  context_skill_source="$PACKAGE_ROOT/skills/afyx-context"
  valid_manifest "$context_skill_source" || { printf 'Invalid Afyx Context provider companion.\n' >&2; exit 1; }
  for context_skill_root in "$skills_root" ${additional_skill_roots[@]+"${additional_skill_roots[@]}"}; do
    context_skill_target="$context_skill_root/afyx-context"
    afyx_classify_skill "$context_skill_target" afyx-context afyx
    case "$AFYX_OWNERSHIP_STATE" in
      NOT_INSTALLED) context_skill_replace=false ;;
      AFYX_OWNED_UNMODIFIED) context_skill_replace=true ;;
      AFYX_OWNED_MODIFIED) replacement_authorized afyx-context || exit 1; context_skill_replace=true ;;
      *) printf 'Refusing automatic ACE companion replacement at %s because ownership is %s.\n' "$context_skill_target" "$AFYX_OWNERSHIP_STATE" >&2; exit 1 ;;
    esac
    # safe_skill_install uses skills_root for its ownership boundary; override
    # it only in the subshell for the currently selected provider root.
    context_skill_result="$(skills_root="$context_skill_root"; safe_skill_install afyx-context 'Afyx Context Companion' "$context_skill_source" "$context_skill_target" "$context_skill_replace" "$context_skill_root")"
    printf 'Afyx Context Companion [%s]: %s\n' "$context_skill_root" "$context_skill_result"
  done
fi

forge_result=skipped
forge_action="$(component_action afyx-forge 'Afyx Forge Core' "$afyx_forge_state" "$(component_version afyx-forge)")"
if [[ "$forge_action" != skip ]]; then
  forge_args=(--runtime-root "$forge_root")
  [[ "$forge_action" == update ]] && forge_args+=(--update)
  [[ "$forge_action" == repair ]] && forge_args+=(--repair)
  "$dry_run" && forge_args+=(--validate-only)
  afyx_run_install_operation afyx-forge "$forge_action" 'Preparing Afyx Forge runtime' bash "$PACKAGE_ROOT/scripts/install-afyx-forge.sh" ${forge_args[@]+"${forge_args[@]}"}
  forge_result="$forge_action"
fi

forge_companion_desired=false
if [[ "$skip_provider_configuration" == false ]]; then
  if [[ -n "$preset" ]]; then
    afyx_component_desired afyx-forge "$preset" "$custom_component_list" "$provider_list" && forge_companion_desired=true
  elif [[ "$forge_action" != skip ]]; then forge_companion_desired=true; fi
fi
if "$forge_companion_desired" && { [[ "$forge_action" != skip ]] || [[ "$afyx_forge_state" == HEALTHY ]]; }; then
  forge_skill_source="$PACKAGE_ROOT/skills/afyx-forge"
  valid_manifest "$forge_skill_source" || { printf 'Invalid Afyx Forge provider companion.\n' >&2; exit 1; }
  for forge_skill_root in "$skills_root" ${additional_skill_roots[@]+"${additional_skill_roots[@]}"}; do
    forge_skill_target="$forge_skill_root/afyx-forge"
    afyx_classify_skill "$forge_skill_target" afyx-forge afyx
    case "$AFYX_OWNERSHIP_STATE" in
      NOT_INSTALLED) forge_skill_replace=false ;;
      AFYX_OWNED_UNMODIFIED) forge_skill_replace=true ;;
      AFYX_OWNED_MODIFIED) replacement_authorized afyx-forge || exit 1; forge_skill_replace=true ;;
      *) printf 'Refusing automatic Forge companion replacement at %s because ownership is %s.\n' "$forge_skill_target" "$AFYX_OWNERSHIP_STATE" >&2; exit 1 ;;
    esac
    forge_skill_result="$(skills_root="$forge_skill_root"; safe_skill_install afyx-forge 'Afyx Forge Companion' "$forge_skill_source" "$forge_skill_target" "$forge_skill_replace" "$forge_skill_root")"
    printf 'Afyx Forge Companion [%s]: %s\n' "$forge_skill_root" "$forge_skill_result"
  done
fi

# Earlier versions also copied the skills into Codex's own folder. Unchanged copies go to the backups; changed ones stay and are named.
if [[ -n "$codex_duplicate_root" ]] && ! "$dry_run"; then
  for skill_id in afyx-efficient-coding afyx-odoo-engineering afyx-engineering-expert afyx-ui-architect afyx-context afyx-forge; do
    [[ -e "$codex_duplicate_root/$skill_id" && -e "$skills_root/$skill_id" ]] || continue
    (skills_root="$codex_duplicate_root"; afyx_remove_skill "$skill_id" "$codex_duplicate_root/$skill_id" afyx) ||
      printf 'Warning: Codex cannot run $%s while %s also exists.\n' "$skill_id" "$codex_duplicate_root/$skill_id" >&2
  done
fi

if ! "$skip_provider_configuration" && ! "$dry_run"; then
  if [[ ",$provider_list," == *,claude,* && "$provider_scope" == global ]]; then
    node "$PACKAGE_ROOT/scripts/afyx-global-routing.mjs" --providers claude --claude-home "$claude_home" --apply || exit $?
  fi
  if [[ ",$provider_list," == *,claude-desktop,* ]]; then
    archive_ids=()
    for id in $(afyx_component_ids); do
      [[ "$(afyx_component_field "$id" type)" == skill ]] || continue
      if [[ -n "$preset" ]]; then
        afyx_component_desired "$id" "$preset" "$custom_component_list" "$provider_list" || continue
      else
        [[ -f "$skills_root/$id/SKILL.md" ]] || continue
      fi
      archive_ids+=("$id")
    done
    if (("${#archive_ids[@]}" > 0)); then
      node "$PACKAGE_ROOT/scripts/afyx-desktop-skills.mjs" apply "${AFYX_INSTALL_ROOT:-$HOME/.afyx}" "${archive_ids[@]}"
    fi
  fi
fi

printf '\nInstallation Summary (v%s)\n[%s] Afyx Efficient Coding\n[%s] Afyx Odoo Engineering\n[%s] Afyx Engineering Expert\n[%s] Afyx Graph\n[%s] Afyx Context Engine\n[%s] Afyx Forge Core\n[NOT_APPLICABLE] Afyx Usage Intelligence (Windows-only)\n' "$kit_pkg_version" "$efficient_result" "$odoo_result" "$expert_result" "$graph_result" "$context_result" "$forge_result"
printf '[%s] Afyx UI Architect\n' "$ui_architect_result"
if [[ "$dry_run" != true && "$validate_only" != true && ( "$update_installed" != true || -n "$preset" ) ]]; then
  receipt_dir="${AFYX_INSTALL_ROOT:-$HOME/.afyx}"
  mkdir -p "$receipt_dir" 2>/dev/null || true
  receipt_path="$receipt_dir/install-receipt.json"
  receipt_tmp="$receipt_path.tmp.$$"

  afyx_csv_to_json_array() {
    local csv="$1" out="" item old_ifs="$IFS"
    IFS=','
    for item in $csv; do
      [[ -n "$item" ]] || continue
      out="${out:+$out, }\"$item\""
    done
    IFS="$old_ifs"
    printf '[%s]' "$out"
  }

  afyx_norm_receipt_status() {
    local cid="$1" raw="$2"
    case "$raw" in
      installed) printf 'INSTALLED' ;;
      updated|replaced|repaired|adopted) printf 'UPDATED' ;;
      current|NO_CHANGE) printf 'NO_CHANGE' ;;
      NOT_INSTALLED) printf 'NOT_SELECTED' ;;
      skipped)
        if [[ -n "${preset:-}" ]] && declare -F afyx_component_desired >/dev/null 2>&1 && afyx_component_desired "$cid" "${preset:-}" "${custom_component_list:-}" "${provider_list:-}"; then
          printf 'NO_CHANGE'
        else
          printf 'NOT_SELECTED'
        fi
        ;;
      *) printf '%s' "$raw" ;;
    esac
  }

  effective_components_json="null"
  if [[ -n "${preset:-}" ]] && declare -F afyx_component_ids >/dev/null 2>&1; then
    eff_items=""
    for cid in $(afyx_component_ids); do
      if afyx_component_desired "$cid" "${preset:-}" "${custom_component_list:-}" "${provider_list:-}"; then
        eff_items="${eff_items:+$eff_items, }\"$cid\""
      fi
    done
    effective_components_json="[$eff_items]"
  fi
  custom_components_json="$(afyx_csv_to_json_array "${custom_component_list//;/,}")"
  binding="$(node "$PACKAGE_ROOT/scripts/afyx-update-preferences.mjs" binding "$receipt_dir" "$workspace_root" "$provider_scope")" || binding=""
  providers_json="$(afyx_csv_to_json_array "$skill_providers")"

  # Never fail an already-completed installation, but never hide a missing receipt either.
  # A directory at the receipt path would make mv move the file inside it, so reject it.
  if [[ -d "$receipt_dir" && ! -L "$receipt_dir" && ! -d "$receipt_path" ]] && cat >"$receipt_tmp" 2>/dev/null <<EOF
{
  "schema": 1,
  "contract": "AfyxInstallReceipt/v1",
  "owner": "afyx",
  "kitVersion": "$kit_pkg_version",
  "preset": "${preset}",
  "effectiveComponents": $effective_components_json,
  "customComponents": $custom_components_json,
  "providers": $providers_json,
  "providerScope": "$provider_scope",
  "installBinding": "$binding",
  "skipProviderConfiguration": $skip_provider_configuration,
  "skipGraphMcp": $skip_graph_mcp,
  "portableWorkspace": $portable_workspace,
  "skipGraphPathUpdate": ${saved_path:-false},
  "issuedAt": "$(date -u +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || printf 'unknown')",
  "components": [
    { "id": "afyx-efficient-coding", "status": "$(afyx_norm_receipt_status afyx-efficient-coding "$efficient_result")", "detail": "outcome=$efficient_result" },
    { "id": "afyx-odoo-engineering", "status": "$(afyx_norm_receipt_status afyx-odoo-engineering "$odoo_result")", "detail": "outcome=$odoo_result" },
    { "id": "afyx-engineering-expert", "status": "$(afyx_norm_receipt_status afyx-engineering-expert "$expert_result")", "detail": "outcome=$expert_result" },
    { "id": "afyx-ui-architect", "status": "$(afyx_norm_receipt_status afyx-ui-architect "$ui_architect_result")", "detail": "outcome=$ui_architect_result" },
    { "id": "afyx-graph", "status": "$(afyx_norm_receipt_status afyx-graph "$graph_result")", "detail": "outcome=$graph_result" },
    { "id": "afyx-context", "status": "$(afyx_norm_receipt_status afyx-context "$context_result")", "detail": "outcome=$context_result" },
    { "id": "afyx-forge", "status": "$(afyx_norm_receipt_status afyx-forge "$forge_result")", "detail": "outcome=$forge_result" },
    { "id": "afyx-usage-intelligence", "status": "NOT_APPLICABLE", "reason": "Windows-only" }
  ]
}
EOF
  then
    chmod 600 "$receipt_tmp" 2>/dev/null || true
    if ! mv -f "$receipt_tmp" "$receipt_path" 2>/dev/null; then
      rm -f "$receipt_tmp"
      printf 'Warning: durable install receipt was not written to %s\n' "$receipt_dir" >&2
    fi
  else
    rm -f "$receipt_tmp" 2>/dev/null || true
    printf 'Warning: durable install receipt was not written to %s\n' "$receipt_dir" >&2
  fi
fi
if [[ "$context_result" != skipped && "$context_result" != NOT_INSTALLED ]]; then
  printf '[NOT PROBED] Capability: afyx-work-ledger (local task ledger and integrity receipts)\n'
  printf '[NOT PROBED] Capability: afyx-impact-simulator (deterministic change blast radius simulation)\n'
  printf '[NOT PROBED] Capability: afyx-db-inspector (read-only contained SQLite schema and data inspection)\n'
  printf '[NOT PROBED] Capability: afyx-env-preflight (host and workspace environment preflight)\n'
  printf '[NOT PROBED] Capability: afyx-cli-compactor (lossless CLI output compaction with recoverable spills)\n'
  printf '[NOT PROBED] Capability: afyx-massive-context (bounded streaming streaming navigation and slice extraction)\n'
fi
if [[ "$forge_result" != skipped && "$forge_result" != NOT_INSTALLED ]]; then
  printf '[NOT PROBED] Capability: afyx-migration-planner (multi-tier migration and rollback planning)\n'
  printf '[NOT PROBED] Capability: afyx-api-contract-validator (cross-spec API contract validation)\n'
fi
if "$dry_run"; then printf 'Dry-run completed; no files or configuration changed.\n'; fi
