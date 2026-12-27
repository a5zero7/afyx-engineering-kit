# shellcheck shell=bash
# Valued long options require a separate, nonempty argument.
afyx_require_option_value() {
  if [[ $# -lt 2 || -z "$2" || "$2" == -* ]]; then
    printf '%s requires a value.\n' "$1" >&2
    return 2
  fi
}

# Graph opens its index with node:sqlite, which needs no flag from 22.13.0 and, in the 23 line, from 23.4.0.
# shellcheck disable=SC2034 # read by the scripts that source this file
AFYX_GRAPH_NODE_REQUIREMENT='Node.js 22.13.0 or newer (23.4.0 or newer in the 23 line)'
afyx_graph_node_supported() {
  local version="${1#v}" major minor
  major="${version%%.*}"; version="${version#*.}"; minor="${version%%.*}"
  [[ "$major" =~ ^[0-9]+$ && "$minor" =~ ^[0-9]+$ ]] || return 1
  ((major >= 24 || (major == 23 && minor >= 4) || (major == 22 && minor >= 13)))
}

# Keep parser-local state supplied by the caller for Bash 3.2 compatibility.
afyx_require_single_option_value() {
  afyx_require_option_value "$@" || return 2
  case "$seen_value_options" in
    *" $1 "*) printf '%s may only be specified once.\n' "$1" >&2; return 2 ;;
  esac
  seen_value_options="$seen_value_options$1 "
}
