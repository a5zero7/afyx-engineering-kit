# shellcheck shell=bash
# Transactional skill lifecycle helpers for Bash 3.2+.

AFYX_SKILL_MARKER='.afyx-install.json'
afyx_backup_root="${AFYX_BACKUP_ROOT:-$HOME/.afyx/backups}"
afyx_backup_limit="${AFYX_BACKUP_LIMIT:-20}"

afyx_sha256() {
  if command -v sha256sum >/dev/null 2>&1; then sha256sum "$1" | awk '{print $1}'
  elif command -v shasum >/dev/null 2>&1; then shasum -a 256 "$1" | awk '{print $1}'
  else printf 'A SHA-256 utility is required.\n' >&2; return 1
  fi
}

afyx_skill_digest() {
  local directory="$1" listing relative digest
  listing="$(mktemp "${TMPDIR:-/tmp}/afyx-skill-digest.XXXXXX")" || return 1
  if ! (
    cd "$directory" || exit 1
    find . -type f ! -path './.git/*' ! -name "$AFYX_SKILL_MARKER" -print |
      LC_ALL=C sort |
      while IFS= read -r relative; do
        digest="$(afyx_sha256 "$relative")" || exit 1
        printf '%s  %s\n' "$digest" "$relative"
      done
  ) >"$listing"; then
    rm -f -- "$listing"
    return 1
  fi
  afyx_sha256 "$listing"
  local status=$?
  rm -f -- "$listing"
  return "$status"
}

afyx_assert_skill_target() {
  local root="$1" target="$2" root_real parent_real
  [[ -n "$root" && -n "$target" && "$target" != "$root" ]] || { printf 'Unsafe empty or root skill target.\n' >&2; return 1; }
  [[ ! -L "$root" && ! -L "$target" ]] || { printf 'Refusing symlinked skill path: %s\n' "$target" >&2; return 1; }
  mkdir -p "$root" || return 1
  root_real="$(cd "$root" && pwd -P)" || return 1
  parent_real="$(cd "$(dirname "$target")" && pwd -P)" || return 1
  [[ "$parent_real" == "$root_real" ]] || { printf 'Skill target escapes configured root: %s\n' "$target" >&2; return 1; }
}

afyx_recover_skill_transaction() {
  local target="$1" old
  old="$(dirname "$target")/.$(basename "$target").afyx-old"
  if [[ -e "$old" && ! -e "$target" ]]; then
    mv "$old" "$target" || return 1
    printf 'Recovered interrupted skill transaction: %s\n' "$target" >&2
  elif [[ -e "$old" && -e "$target" ]]; then
    printf 'Ambiguous interrupted skill transaction; preserve both %s and %s for manual recovery.\n' "$target" "$old" >&2
    return 1
  fi
}

afyx_marker_value() {
  local marker="$1" field="$2"
  sed -n "s/.*\"$field\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$marker" | head -n 1
}

# Sets AFYX_OWNERSHIP_STATE to NOT_INSTALLED, AFYX_OWNED_UNMODIFIED,
# AFYX_OWNED_MODIFIED, EXTERNAL_UPSTREAM, FOREIGN_UNPROVEN, or UNSAFE.
afyx_classify_skill() {
  local target="$1" component="$2" expected_owner="$3" marker owner marked_component recorded actual repository revision head remote dirty
  AFYX_OWNERSHIP_STATE=FOREIGN_UNPROVEN
  [[ -e "$target" || -L "$target" ]] || { AFYX_OWNERSHIP_STATE=NOT_INSTALLED; return 0; }
  [[ ! -L "$target" && -d "$target" ]] || { AFYX_OWNERSHIP_STATE=UNSAFE; return 0; }
  marker="$target/$AFYX_SKILL_MARKER"
  [[ -f "$marker" && ! -L "$marker" ]] || return 0
  owner="$(afyx_marker_value "$marker" owner)"
  marked_component="$(afyx_marker_value "$marker" component)"
  [[ "$owner" == "$expected_owner" && ( "$marked_component" == "$component" || "$marked_component" == "${component#afyx-}" || "afyx-$marked_component" == "$component" ) ]] || return 0
  if [[ "$owner" == afyx ]]; then
    recorded="$(afyx_marker_value "$marker" content_sha256)"
    [[ ${#recorded} -eq 64 && "$recorded" != *[!0-9a-fA-F]* ]] || return 0
    actual="$(afyx_skill_digest "$target")" || { AFYX_OWNERSHIP_STATE=UNSAFE; return 0; }
    if [[ "$actual" == "$recorded" ]]; then AFYX_OWNERSHIP_STATE=AFYX_OWNED_UNMODIFIED
    else AFYX_OWNERSHIP_STATE=AFYX_OWNED_MODIFIED; fi
    return 0
  fi
  repository="$(afyx_marker_value "$marker" source_repository)"
  revision="$(afyx_marker_value "$marker" source_revision)"
  [[ -d "$target/.git" && ${#revision} -eq 40 ]] || return 0
  head="$(git -C "$target" rev-parse HEAD 2>/dev/null)" || return 0
  remote="$(git -C "$target" remote get-url origin 2>/dev/null)" || return 0
  dirty="$(git -C "$target" status --porcelain 2>/dev/null)" || return 0
  if [[ "$head" == "$revision" && "$remote" == "$repository" && -z "$dirty" ]]; then
    AFYX_OWNERSHIP_STATE=EXTERNAL_UPSTREAM
  else
    AFYX_OWNERSHIP_STATE=FOREIGN_UNPROVEN
  fi
}

# Sets AFYX_LEGACY_PROVENANCE to MATCH, MODIFIED, FOREIGN, or UNKNOWN.
afyx_legacy_skill_provenance() {
  local target="$1" component="$2" owner="$3" legacy_digest="${4:-}" legacy_version="${5:-}" repository="${6:-}" revision="${7:-}"
  local actual manifest name version remote dirty head
  AFYX_LEGACY_PROVENANCE=UNKNOWN
  [[ -d "$target" && ! -L "$target" && ! -e "$target/$AFYX_SKILL_MARKER" ]] || return 0
  if [[ "$owner" == afyx ]]; then
    [[ ${#legacy_digest} -eq 64 && "$legacy_digest" != *[!0-9a-fA-F]* ]] || return 0
    actual="$(afyx_skill_digest "$target")" || return 0
    if [[ "$actual" == "$legacy_digest" ]]; then AFYX_LEGACY_PROVENANCE=MATCH; return 0; fi
    manifest="$target/SKILL.md"
    [[ -f "$manifest" && ! -L "$manifest" ]] || return 0
    name="$(sed -n 's/^name:[[:space:]]*\([^[:space:]]*\).*/\1/p' "$manifest" | head -n 1)"
    version="$(sed -n 's/^[[:space:]]*version:[[:space:]]*"\{0,1\}\([^"[:space:]]*\).*/\1/p' "$manifest" | head -n 1)"
    if [[ -z "$name" ]]; then return 0
    elif [[ "$name" != "$component" && "$name" != "${component#afyx-}" && "afyx-$name" != "$component" ]]; then AFYX_LEGACY_PROVENANCE=FOREIGN
    elif [[ -n "$version" && "$version" == "$legacy_version" ]]; then AFYX_LEGACY_PROVENANCE=MODIFIED
    fi
    return 0
  fi
  [[ -d "$target/.git" ]] || return 0
  remote="$(git -C "$target" remote get-url origin 2>/dev/null)" || return 0
  [[ "$remote" == "$repository" ]] || { AFYX_LEGACY_PROVENANCE=FOREIGN; return 0; }
  dirty="$(git -C "$target" status --porcelain 2>/dev/null)" || return 0
  [[ -z "$dirty" ]] || { AFYX_LEGACY_PROVENANCE=MODIFIED; return 0; }
  head="$(git -C "$target" rev-parse HEAD 2>/dev/null)" || return 0
  [[ "$head" == "$revision" ]] && AFYX_LEGACY_PROVENANCE=MATCH
}

afyx_write_skill_marker() {
  local target="$1" component="$2" owner="$3" version="$4" repository="${5:-}" revision="${6:-}" digest
  digest=''
  if [[ "$owner" == afyx ]]; then digest="$(afyx_skill_digest "$target")" || return 1; fi
  cat >"$target/$AFYX_SKILL_MARKER" <<EOF
{
  "schema": 1,
  "product": "Afyx Codex Engineering Kit",
  "component": "$component",
  "owner": "$owner",
  "version": "$version",
  "content_sha256": "$digest",
  "source_repository": "$repository",
  "source_revision": "$revision"
}
EOF
  if [[ "$owner" == upstream && -d "$target/.git" ]]; then
    mkdir -p "$target/.git/info" || return 1
    grep -qxF "/$AFYX_SKILL_MARKER" "$target/.git/info/exclude" 2>/dev/null || printf '/%s\n' "$AFYX_SKILL_MARKER" >>"$target/.git/info/exclude"
  fi
}

# Refuse symlinked ancestors as well as linked payload entries. Recovery copies
# include .git, ownership markers, hidden files and empty directories.
afyx_assert_backup_path() {
  local current="$1"
  [[ "$current" != *$'\n'* && "$current" != *$'\r'* ]] || return 1
  # A Windows program that starts Git Bash hands over C:/... in paths and in PWD. Climbing from there never reaches /.
  if [[ "$current" != /* ]] && command -v cygpath >/dev/null 2>&1; then current="$(cygpath -u -a -- "$current" 2>/dev/null)" || return 1; fi
  [[ "$current" == /* ]] || current="$PWD/$current"
  [[ "$current" == /* ]] || return 1
  while [[ "$current" != / && -n "$current" ]]; do
    [[ ! -L "$current" ]] || { printf 'Refusing symlinked backup path: %s\n' "$current" >&2; return 1; }
    current="${current%/*}"
  done
}

# Same contract as afyx-provider-backup.mjs: inside a test runner the default store must
# resolve under a temporary HOME; anything else fails explicitly (no redirect).
# Prints the physical identity of an absolute path for containment checks: the deepest
# existing ancestor is resolved with `pwd -P` (symlinks, junctions, `..`), and under
# MSYS/Cygwin the mount (/tmp), drive (/c/...) and native (C:\...) spellings, including
# 8.3 short names, collapse to one case-folded long Windows form. A missing component may
# not be `.` or `..`. Returns 1 when no identity can be established.
afyx_path_identity() {
  local path="$1" suffix="" ancestor physical
  if command -v cygpath >/dev/null 2>&1; then
    [[ "$path" == /* || "$path" =~ ^[A-Za-z]:[\\/] ]] || return 1
    path="$(cygpath -u -- "$path" 2>/dev/null)" || return 1
  fi
  [[ "$path" == /* ]] || return 1
  ancestor="${path%/}"
  while [[ -n "$ancestor" && ! -d "$ancestor" ]]; do
    case "${ancestor##*/}" in ''|.|..) return 1 ;; esac
    suffix="/${ancestor##*/}$suffix"
    ancestor="${ancestor%/*}"
  done
  physical="$(cd -P -- "${ancestor:-/}" 2>/dev/null && pwd -P)" || return 1
  if command -v cygpath >/dev/null 2>&1; then
    physical="$(cygpath -m -l -- "$physical" 2>/dev/null)" || return 1
    printf '%s%s\n' "${physical%/}" "$suffix" | tr '[:upper:]' '[:lower:]'
  else
    printf '%s%s\n' "${physical%/}" "$suffix"
  fi
}

# Which folders receive the skills of the selected hosts; install, verify and uninstall all ask here.
# Codex and Antigravity both read ~/.agents/skills, and Codex loads nothing for $name when two skills share that name,
# so both use that one copy. shared-skills-hosts records which hosts need it: it is removed with the last of them.
#   afyx_resolve_skill_roots <install|uninstall> <host,host>
# Reads and sets skills_root; sets additional_skill_roots, duplicate_skill_roots, shared_skill_hosts and kept_skills_root.
afyx_resolve_skill_roots() {
  [[ "$workspace_root" == /* || "$workspace_root" =~ ^[A-Za-z]:[\\/] ]] || workspace_root="$PWD/$workspace_root"
  workspace_root="$(cd -- "$workspace_root" 2>/dev/null && pwd || printf '%s' "$workspace_root")"
  local mode="$1" providers=",$2," shared="$HOME/.agents/skills" workspace_skills="$workspace_root/.agents/skills" codex_skills="$codex_home/skills"
  local main="$skills_root" shared_id workspace_id main_shared=false codex=false workspace_antigravity=false installed=false recorded=false uses_shared=false leaving=false host marker root seen id
  local roots=()
  shared_skill_hosts=""; duplicate_skill_roots=(); additional_skill_roots=(); kept_skills_root=""
  shared_hosts_path="${AFYX_INSTALL_ROOT:-$HOME/.afyx}/shared-skills-hosts"
  shared_id="$(afyx_path_identity "$shared" || printf '%s' "$shared")"
  workspace_id="$(afyx_path_identity "$workspace_skills" || printf '%s' "$workspace_skills")"
  [[ "$(afyx_path_identity "$main" || printf '%s' "$main")" != "$shared_id" ]] || main_shared=true
  [[ "$providers" != *,codex,* ]] || codex=true
  [[ "$providers" != *,antigravity,* || "$provider_scope" != workspace ]] || workspace_antigravity=true
  for marker in "$shared"/afyx-*/.afyx-install.json; do [[ ! -f "$marker" ]] || installed=true; done
  [[ ! -f "$shared_hosts_path" ]] || recorded=true
  # An installation from before this record belongs to Codex. A record without skills is a leftover.
  if ! "$installed"; then :
  elif "$recorded"; then
    for host in codex antigravity; do ! tr -d '\r' < "$shared_hosts_path" | grep -qx "$host" || shared_skill_hosts="$shared_skill_hosts $host"; done
  else shared_skill_hosts=" codex"; fi
  if "$workspace_antigravity" && "$main_shared" && { "$codex" || "$installed" || [[ "$workspace_id" == "$shared_id" ]]; }; then uses_shared=true; fi
  if [[ "$mode" == uninstall ]]; then
    local remaining=""
    for host in $shared_skill_hosts; do
      if [[ "$providers" == *",$host,"* ]]; then leaving=true; else remaining="$remaining $host"; fi
    done
    shared_skill_hosts="$remaining"
    if "$codex" || "$leaving"; then
      roots+=("$main")
    fi
    ! "$codex" || roots+=("$codex_skills")
    ! "$workspace_antigravity" || roots+=("$workspace_skills")
    # Whatever the folder is called here (home as the project, Codex home beside it), the shared copy stays while another host needs it.
    if ! "$skills_root_explicit" && [[ -n "$shared_skill_hosts" ]]; then
      local own=()
      for root in ${roots[@]+"${roots[@]}"}; do
        if [[ "$(afyx_path_identity "$root" || printf '%s' "$root")" == "$shared_id" ]]; then kept_skills_root="$shared"; else own+=("$root"); fi
      done
      roots=(${own[@]+"${own[@]}"})
    fi
  else
    if "$codex"; then
      roots+=("$main")
      # Beside AFYX skills in the shared folder, a copy here would be the second one Codex finds.
      if ! "$main_shared" && ! "$workspace_antigravity" && ! "$installed"; then roots+=("$codex_skills"); fi
    fi
    if "$uses_shared"; then roots+=("$shared"); elif "$workspace_antigravity"; then roots+=("$workspace_skills"); fi
    if "$main_shared"; then
      # The same folder under another name is not a second copy.
      if "$codex" && id="$(afyx_path_identity "$codex_skills")" && [[ "$id" != "$shared_id" ]]; then duplicate_skill_roots+=("$codex_skills"); fi
      if { "$codex" || "$uses_shared"; } && [[ "$workspace_id" != "$shared_id" ]]; then duplicate_skill_roots+=("$workspace_skills"); fi
      if "$codex" && [[ "$shared_skill_hosts" != *codex* ]]; then shared_skill_hosts="$shared_skill_hosts codex"; fi
      if "$uses_shared" && [[ "$shared_skill_hosts" != *antigravity* ]]; then shared_skill_hosts="$shared_skill_hosts antigravity"; fi
    fi
  fi
  if [[ "$providers" == *,antigravity,* && "$provider_scope" != workspace ]]; then
    roots+=("$gemini_home/config/skills" "$gemini_home/antigravity-cli/skills" "$gemini_home/antigravity/skills")
  fi
  if [[ "$providers" == *,claude,* ]]; then
    if [[ "$provider_scope" == workspace ]]; then roots+=("$workspace_root/.claude/skills"); else roots+=("$claude_home/skills"); fi
  fi
  # Without a host folder of its own (Claude Desktop) the shared copy is never its to remove.
  if [[ "$mode" == uninstall ]] && ! "$skills_root_explicit" && (("${#roots[@]}" == 0)) && [[ -n "$shared_skill_hosts" ]]; then kept_skills_root="$shared"; fi
  if ! "$skills_root_explicit" && (("${#roots[@]}" > 0)); then skills_root="${roots[0]}"; fi
  seen="$(afyx_path_identity "$skills_root" || printf '%s' "$skills_root")"
  for root in ${roots[@]+"${roots[@]}"}; do
    id="$(afyx_path_identity "$root" || printf '%s' "$root")"
    ! printf '%s\n' "$seen" | grep -Fqx -- "$id" || continue
    seen="$seen"$'\n'"$id"; additional_skill_roots+=("$root")
  done
  record_shared_hosts="$recorded"
  if [[ "$mode" != uninstall ]] && "$main_shared" && { "$codex" || "$uses_shared"; }; then record_shared_hosts=true; fi
  # Nothing is selected in the primary folder when the only copy there belongs to other hosts.
  skip_primary_skills=false
  if [[ -n "$kept_skills_root" ]] && (("${#roots[@]}" == 0)); then skip_primary_skills=true; fi
}

# afyx_record_shared_skill_hosts "<host host>"; no host removes the record.
afyx_record_shared_skill_hosts() {
  local host
  if [[ -z "${1// /}" ]]; then rm -f -- "$shared_hosts_path"; return 0; fi
  mkdir -p -- "$(dirname -- "$shared_hosts_path")" && for host in $1; do printf '%s\n' "$host"; done | sort -u > "$shared_hosts_path"
}

afyx_assert_backup_isolation() {
  [[ -n "${NODE_TEST_CONTEXT:-}${PYTEST_CURRENT_TEST:-}${VITEST:-}${AFYX_TEST_RUNNER:-}" ]] || return 0
  [[ -z "${AFYX_BACKUP_ROOT:-}" && "${AFYX_ALLOW_PRODUCTION_BACKUP_IN_TEST:-}" != 1 ]] || return 0
  local root temp candidate
  if root="$(afyx_path_identity "$afyx_backup_root")"; then
    for candidate in "${TMPDIR:-}" "${TEMP:-}" "${TMP:-}" /tmp /var/folders /private/var/folders; do
      # Only existing temporary roots count, and never a filesystem or drive root.
      [[ -n "$candidate" && -d "$candidate" ]] || continue
      temp="$(afyx_path_identity "$candidate")" || continue
      temp="${temp%/}"
      [[ -n "$temp" && ! "$temp" =~ ^[A-Za-z]:$ ]] || continue
      [[ "$root/" != "$temp/"* ]] || return 0
    done
  fi
  printf 'BACKUP_TEST_ISOLATION_REQUIRED: refusing production backup store %s inside a test runner; set AFYX_BACKUP_ROOT or a temporary HOME.\n' "$afyx_backup_root" >&2
  return 1
}

afyx_backup_digest() (
  set -o pipefail
  local directory="$1" listing relative digest
  afyx_assert_backup_path "$directory" || exit 1
  [[ -d "$directory" ]] || exit 1
  listing="$(mktemp "${TMPDIR:-/tmp}/afyx-backup-digest.XXXXXX")" || exit 1
  trap 'rm -f -- "$listing"' EXIT
  (
    cd "$directory" || exit 1
    find . -mindepth 1 -print0 |
    while IFS= read -r -d '' relative; do
      [[ "$relative" != *$'\n'* && "$relative" != *$'\r'* ]] || exit 1
      [[ ! -L "$relative" ]] || { printf 'Refusing linked backup content: %s\n' "$relative" >&2; exit 1; }
      if [[ -d "$relative" ]]; then printf 'D  %s\n' "${relative#./}"
      elif [[ -f "$relative" ]]; then
        digest="$(afyx_sha256 "$relative")" || exit 1
        printf 'F %s  %s\n' "$digest" "${relative#./}"
      else printf 'Refusing special backup content: %s\n' "$relative" >&2; exit 1
      fi
    done
  ) | LC_ALL=C sort >"$listing" || exit 1
  # Match an empty-tree manifest explicitly rather than hashing no records.
  [[ -s "$listing" ]] || printf '\n' >"$listing"
  afyx_sha256 "$listing"
)

afyx_backup_skill() (
  local component="$1" target="$2" protect="${3:-false}" root destination before copied limit
  local candidate base receipt eligible count record_digest
  [[ "$component" =~ ^[a-z0-9][a-z0-9-]*$ ]] || { printf 'Invalid backup component.\n' >&2; exit 1; }
  afyx_assert_backup_isolation || exit 1
  root="$afyx_backup_root/$component"
  afyx_assert_backup_path "$root" || exit 1
  mkdir -p "$root" || exit 1
  afyx_assert_backup_path "$root" || exit 1
  # Atomic and deliberately fail-closed: interrupted locks require inspection.
  mkdir "$root/.afyx-backup.lock" 2>/dev/null || { printf 'Backup already active or stale lock requires inspection: %s\n' "$root/.afyx-backup.lock" >&2; exit 1; }
  eligible=''
  trap '[[ -z "$eligible" ]] || rm -f -- "$eligible"; rmdir "$root/.afyx-backup.lock"' EXIT
  limit="$afyx_backup_limit"
  if [[ ! "$limit" =~ ^[0-9]+$ ]] || [[ "$limit" -le 0 ]]; then limit=20; fi
  before="$(afyx_backup_digest "$target")" || exit 1
  destination="$(mktemp -d "$root/$(date +%Y%m%d-%H%M%S)-XXXXXXXX")" || exit 1
  # Copy contents into our exclusively created directory, including dotfiles.
  cp -a "$target/." "$destination/" || exit 1
  copied="$(afyx_backup_digest "$destination")" || exit 1
  [[ "$before" == "$copied" && "$(afyx_backup_digest "$target")" == "$before" ]] || {
    printf 'Backup verification failed; history and incomplete copy preserved: %s\n' "$destination" >&2; exit 1;
  }
  printf 'AfyxSkillBackup/v1\n%s\n%s\n%s\n' "$component" "${destination##*/}" "$copied" >"$destination.afyx-backup" || exit 1
  [[ "$protect" != true ]] || printf 'active rollback' >"$destination.afyx-active" || exit 1
  eligible="$(mktemp "${TMPDIR:-/tmp}/afyx-backup-retention.XXXXXX")" || exit 1
  # Regex names alone never establish ownership. Count only completed receipts
  # whose full current payload still verifies; legacy/active/foreign stays put.
  for candidate in "$root"/*; do
    [[ -d "$candidate" && ! -L "$candidate" ]] || continue
    [[ ! -e "$candidate.afyx-active" && ! -L "$candidate.afyx-active" ]] || continue
    base="${candidate##*/}"; receipt="$candidate.afyx-backup"
    [[ "$base" =~ ^[0-9]{8}-[0-9]{6}-[a-zA-Z0-9_-]+$ && -f "$receipt" && ! -L "$receipt" ]] || continue
    [[ "$(sed -n '1p' "$receipt")" == AfyxSkillBackup/v1 && "$(sed -n '2p' "$receipt")" == "$component" && "$(sed -n '3p' "$receipt")" == "$base" && "$(wc -l <"$receipt" | tr -d ' ')" == 4 ]] || continue
    record_digest="$(sed -n '4p' "$receipt")"
    [[ "$record_digest" =~ ^[0-9a-f]{64}$ ]] || continue
    [[ "$(afyx_backup_digest "$candidate")" == "$record_digest" ]] || continue
    printf '%s\n' "$candidate" >>"$eligible"
  done
  LC_ALL=C sort -o "$eligible" "$eligible" || exit 1
  count="$(wc -l <"$eligible" | tr -d ' ')"
  [[ "$protect" != true ]] || count=$((count + 1))
  while IFS= read -r candidate; do
    [[ "$count" -gt "$limit" ]] || break
    [[ "$candidate" != "$destination" ]] || continue
    afyx_assert_backup_path "$candidate" || exit 1
    rm -rf -- "$candidate" || exit 1
    rm -f -- "$candidate.afyx-backup" || exit 1
    count=$((count - 1))
  done <"$eligible"
  printf '%s' "$destination"
)
# Remove verified backups while preserving the requested newest entries.
afyx_purge_skill_backups() (
  local component="$1" dry="$2" keep="$3" root="$afyx_backup_root/$1" file candidate receipt name digest count
  [[ "$keep" == 0 || "$keep" == 5 ]] || exit 2
  afyx_assert_backup_isolation || exit 1
  afyx_assert_backup_path "$root" || exit 1
  [[ -d "$root" ]] || exit 0
  if [[ "$dry" != true ]]; then
    mkdir "$root/.afyx-backup.lock" 2>/dev/null || { printf 'Backup lock is active; purge refused.\n' >&2; exit 1; }
  elif [[ -e "$root/.afyx-backup.lock" || -L "$root/.afyx-backup.lock" ]]; then
    printf 'Backup lock is active; purge preview refused.\n' >&2; exit 1
  fi
  file=''
  trap '[[ -z "$file" ]] || rm -f -- "$file"; [[ "$dry" == true ]] || rmdir "$root/.afyx-backup.lock"' EXIT
  file="$(mktemp "${TMPDIR:-/tmp}/afyx-purge.XXXXXX")" || exit 1
  for candidate in "$root"/*; do
    [[ -d "$candidate" && ! -L "$candidate" && ! -e "$candidate.afyx-active" && ! -L "$candidate.afyx-active" ]] || continue
    name="${candidate##*/}"; receipt="$candidate.afyx-backup"
    [[ "$name" =~ ^[0-9]{8}-[0-9]{6}-[a-zA-Z0-9_-]+$ && -f "$receipt" && ! -L "$receipt" ]] || continue
    [[ "$(sed -n '1p' "$receipt")" == AfyxSkillBackup/v1 && "$(sed -n '2p' "$receipt")" == "$component" &&
       "$(sed -n '3p' "$receipt")" == "$name" && "$(wc -l <"$receipt" | tr -d ' ')" == 4 ]] || continue
    digest="$(sed -n '4p' "$receipt")"
    [[ "$digest" =~ ^[0-9a-f]{64}$ && "$(afyx_backup_digest "$candidate")" == "$digest" ]] || continue
    printf '%s\n' "$candidate" >>"$file"
  done
  LC_ALL=C sort -o "$file" "$file" || exit 1
  count="$(wc -l <"$file" | tr -d ' ')"
  while IFS= read -r candidate; do
    [[ "$count" -gt "$keep" ]] || break
    printf '[BACKUP-PURGE] %s %q\n' "$([[ "$dry" == true ]] && printf 'would remove' || printf 'remove')" "$candidate"
    if [[ "$dry" != true ]]; then
      afyx_assert_backup_path "$candidate" || exit 1
      [[ ! -e "$candidate.afyx-active" && ! -L "$candidate.afyx-active" ]] || exit 1
      receipt="$candidate.afyx-backup"
      [[ -f "$receipt" && ! -L "$receipt" ]] || exit 1
      digest="$(sed -n '4p' "$receipt")"
      [[ "$(sed -n '1p' "$receipt")" == AfyxSkillBackup/v1 && "$(sed -n '2p' "$receipt")" == "$component" &&
         "$(sed -n '3p' "$receipt")" == "${candidate##*/}" && "$digest" =~ ^[0-9a-f]{64}$ &&
         "$(afyx_backup_digest "$candidate")" == "$digest" ]] || exit 1
      rm -rf -- "$candidate" && rm -f -- "$candidate.afyx-backup" || exit 1
    fi
    count=$((count - 1))
  done <"$file"
)

afyx_adopt_legacy_skill() {
  local component="$1" target="$2" owner="$3" version="${4:-}" legacy_digest="${5:-}" legacy_version="${6:-}" repository="${7:-}" revision="${8:-}"
  local state backup before after exclude exclude_entry exclude_had=false exclude_tmp root="${skills_root:-$(dirname "$target")}"
  afyx_assert_skill_target "$root" "$target" || return 1
  afyx_recover_skill_transaction "$target" || return 1
  afyx_classify_skill "$target" "$component" "$owner"; state="$AFYX_OWNERSHIP_STATE"
  if [[ "$state" == AFYX_OWNED_UNMODIFIED || "$state" == EXTERNAL_UPSTREAM ]]; then printf 'ALREADY_ADOPTED'; return 0; fi
  [[ ! -e "$target/$AFYX_SKILL_MARKER" ]] || {
    printf 'Refusing to adopt %s because ownership metadata already exists but is not valid.\n' "$component" >&2; return 1;
  }
  afyx_legacy_skill_provenance "$target" "$component" "$owner" "$legacy_digest" "$legacy_version" "$repository" "$revision"
  [[ "$AFYX_LEGACY_PROVENANCE" == MATCH ]] || {
    printf 'Refusing to adopt %s because legacy provenance is %s.\n' "$component" "$AFYX_LEGACY_PROVENANCE" >&2; return 1;
  }
  backup="$(afyx_backup_skill "$component" "$target" true)" || return 1
  before="$(afyx_skill_digest "$target")" || return 1
  after="$(afyx_skill_digest "$backup")" || return 1
  [[ "$before" == "$after" ]] || { printf '%s adoption backup verification failed.\n' "$component" >&2; return 1; }
  if [[ "$owner" == upstream ]]; then
    afyx_legacy_skill_provenance "$backup" "$component" "$owner" "$legacy_digest" "$legacy_version" "$repository" "$revision"
    [[ "$AFYX_LEGACY_PROVENANCE" == MATCH ]] || {
      printf '%s adoption backup provenance verification failed.\n' "$component" >&2; return 1;
    }
  fi
  exclude="$target/.git/info/exclude"; exclude_entry="/$AFYX_SKILL_MARKER"
  [[ -f "$exclude" ]] && grep -qxF "$exclude_entry" "$exclude" && exclude_had=true
  if ! afyx_write_skill_marker "$target" "$component" "$owner" "$version" "$repository" "$revision"; then
    rm -f -- "$target/$AFYX_SKILL_MARKER"; return 1
  fi
  afyx_classify_skill "$target" "$component" "$owner"; state="$AFYX_OWNERSHIP_STATE"
  if [[ "$state" != AFYX_OWNED_UNMODIFIED && "$state" != EXTERNAL_UPSTREAM ]]; then
    rm -f -- "$target/$AFYX_SKILL_MARKER"
    if [[ "$owner" == upstream && "$exclude_had" == false && -f "$exclude" ]]; then
      exclude_tmp="$exclude.afyx-tmp-$$"
      grep -vxF "$exclude_entry" "$exclude" >"$exclude_tmp" || true
      mv "$exclude_tmp" "$exclude"
    fi
    printf '%s post-adoption ownership verification failed.\n' "$component" >&2
    return 1
  fi
  rm -f -- "$backup.afyx-active" || return 1
  printf 'ADOPTED backup=%s' "$backup"
}

afyx_promote_skill() {
  local component="$1" label="$2" stage="$3" target="$4" owner="$5" version="$6" repository="${7:-}" revision="${8:-}" authorize="${9:-false}"
  local parent old='' backup='' expected state
  expected="$owner"
  afyx_assert_skill_target "$skills_root" "$target" || return 1
  afyx_recover_skill_transaction "$target" || return 1
  [[ -d "$stage" && ! -L "$stage" ]] || { printf '%s staging directory is unsafe.\n' "$label" >&2; return 1; }
  afyx_skill_manifest_check "$stage" "$(afyx_component_field "$component" version_required)" || { printf '%s staged manifest is invalid: %s.\n' "$label" "$AFYX_DETAIL" >&2; return 1; }
  afyx_write_skill_marker "$stage" "$component" "$owner" "$version" "$repository" "$revision" || return 1
  chmod 755 "$stage" || return 1
  afyx_classify_skill "$target" "$component" "$expected"; state="$AFYX_OWNERSHIP_STATE"
  if [[ "$state" != NOT_INSTALLED ]]; then
    case "$state" in
      AFYX_OWNED_UNMODIFIED|EXTERNAL_UPSTREAM) ;;
      AFYX_OWNED_MODIFIED)
        [[ "$authorize" == true ]] || { printf 'Refusing to replace %s (%s) without explicit repair authorization.\n' "$target" "$state" >&2; return 1; } ;;
      FOREIGN_UNPROVEN)
        printf 'Refusing to take ownership of %s (%s).\n' "$target" "$state" >&2; return 1 ;;
      *) printf 'Refusing unsafe skill target %s (%s).\n' "$target" "$state" >&2; return 1 ;;
    esac
    backup="$(afyx_backup_skill "$component" "$target" true)" || return 1
    parent="$(dirname "$target")"; old="$parent/.$(basename "$target").afyx-old"
    [[ ! -e "$old" ]] || { printf 'Transaction recovery path already exists: %s\n' "$old" >&2; return 1; }
    mv "$target" "$old" || return 1
  fi
  if ! mv "$stage" "$target"; then
    [[ -n "$old" && -e "$old" && ! -e "$target" ]] && mv "$old" "$target"
    return 1
  fi
  afyx_classify_skill "$target" "$component" "$expected"
  if [[ "$AFYX_OWNERSHIP_STATE" != AFYX_OWNED_UNMODIFIED && "$AFYX_OWNERSHIP_STATE" != EXTERNAL_UPSTREAM ]]; then
    rm -rf -- "$target"
    if [[ -n "$old" && -e "$old" ]]; then
      if mv "$old" "$target"; then
        afyx_classify_skill "$target" "$component" "$expected"
        if [[ "$AFYX_OWNERSHIP_STATE" == AFYX_OWNED_UNMODIFIED || "$AFYX_OWNERSHIP_STATE" == AFYX_OWNED_MODIFIED || "$AFYX_OWNERSHIP_STATE" == EXTERNAL_UPSTREAM ]]; then
          [[ -z "$backup" ]] || rm -f -- "$backup.afyx-active"
          printf '%s post-install ownership verification failed (previous skill restored safely).\n' "$label" >&2
          return 1
        fi
      fi
      printf '%s post-install ownership verification failed and rollback verification was incomplete; protected backup preserved at %s.\n' "$label" "$backup" >&2
      return 1
    fi
    printf '%s post-install ownership verification failed.\n' "$label" >&2
    return 1
  fi
  if [[ -n "$old" && -e "$old" ]]; then rm -rf -- "$old"; fi
  if [[ -n "$backup" ]]; then rm -f -- "$backup.afyx-active" || return 1; printf 'Backup: %s\n' "$backup" >&2; fi
  return 0
}

afyx_remove_skill() {
  local component="$1" target="$2" expected_owner="$3" state backup
  afyx_assert_skill_target "$skills_root" "$target" || return 1
  afyx_recover_skill_transaction "$target" || return 1
  afyx_classify_skill "$target" "$component" "$expected_owner"; state="$AFYX_OWNERSHIP_STATE"
  [[ "$state" == NOT_INSTALLED ]] && return 0
  [[ "$state" == AFYX_OWNED_UNMODIFIED || "$state" == EXTERNAL_UPSTREAM ]] || {
    printf 'Refusing to remove %s because installed ownership is %s.\n' "$target" "$state" >&2; return 1;
  }
  backup="$(afyx_backup_skill "$component" "$target" true)" || return 1
  rm -rf -- "$target" || return 1
  rm -f -- "$backup.afyx-active" || return 1
  printf 'Removed: %s (backup: %s)\n' "$target" "$backup"
}

afyx_migrate_legacy_skills() {
  local target_roots=("$@") root pair legacy_id canonical_id label source legacy_path canonical_path backup stage
  for root in ${target_roots[@]+"${target_roots[@]}"}; do
    [[ -n "$root" && -d "$root" ]] || continue
    for pair in "efficient-coding|afyx-efficient-coding|Afyx Efficient Coding|${BUNDLED_EFFICIENT:-}" "odoo-engineering|afyx-odoo-engineering|Afyx Odoo Engineering|${BUNDLED_ODOO:-}"; do
      IFS='|' read -r legacy_id canonical_id label source <<< "$pair"
      [[ " ${AFYX_MIGRATE_EXCLUDE:-} " == *" $legacy_id "* || " ${AFYX_MIGRATE_EXCLUDE:-} " == *" $canonical_id "* ]] && continue
      legacy_path="$root/$legacy_id"
      canonical_path="$root/$canonical_id"
      [[ -d "$legacy_path" ]] || continue

      [[ ! -L "$root" && ! -L "$legacy_path" && ! -L "$canonical_path" ]] || continue
      afyx_classify_skill "$legacy_path" "$legacy_id" afyx
      if [[ "$AFYX_OWNERSHIP_STATE" != AFYX_OWNED_UNMODIFIED ]]; then
        afyx_legacy_skill_provenance "$legacy_path" "$legacy_id" afyx \
          "$(afyx_component_field "$canonical_id" legacy_content_digest_bash)" \
          "$(afyx_component_field "$canonical_id" legacy_version)"
        if [[ "$AFYX_LEGACY_PROVENANCE" != MATCH ]]; then
          printf '[LEGACY-DETECTED] %s preserved; ownership not verified.\n' "$legacy_id"
          continue
        fi
      fi

      backup="$(afyx_backup_skill "$canonical_id" "$legacy_path" true)" || continue
      if [[ -n "$source" && -d "$source" ]]; then
        afyx_classify_skill "$canonical_path" "$canonical_id" afyx
        if [[ "$AFYX_OWNERSHIP_STATE" != AFYX_OWNED_UNMODIFIED ]]; then
          stage="$(mktemp -d "$root/.$canonical_id.afyx-stage.XXXXXX")" || continue
          if cp -R "$source/." "$stage/"; then
            (skills_root="$root"; afyx_promote_skill "$canonical_id" "$label" "$stage" "$canonical_path" afyx "$(afyx_skill_version "$source")") || :
          fi
          [[ ! -d "$stage" ]] || rm -rf -- "$stage"
        fi
      fi

      afyx_classify_skill "$canonical_path" "$canonical_id" afyx
      if [[ "$AFYX_OWNERSHIP_STATE" == AFYX_OWNED_UNMODIFIED ]]; then
        rm -rf -- "$legacy_path"
        rm -f -- "$backup.afyx-active"
        printf '[MIGRATED] %s -> %s at %s (backup: %s)\n' "$legacy_id" "$canonical_id" "$root" "$backup"
      fi
    done
  done
}
