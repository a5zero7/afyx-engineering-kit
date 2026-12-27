# Afyx Installer Troubleshooting and Recovery Guide

This guide documents diagnostic steps, common failure modes, and recovery procedures
for the Afyx Code Engineering Kit Windows installer (`install.ps1`, `AfyxSetup.exe`, `update.ps1`, `verify.ps1`, and `uninstall.ps1`).

---

## 1. Prerequisite and Host Detection Failures

### Node.js runtime missing or too old
- **Symptom:** The installer stops with `REQUIRED: Afyx Graph requires Node.js 22.13.0 or newer (23.4.0 or newer in the 23 line)`
  or `Node.js >=22.5.0 is required for Afyx Context`. A Graph that is already installed prints `Unsupported Node.js version`.
- **Cause:** Afyx Context Engine requires Node.js 22.5.0. Afyx Graph also needs `node:sqlite` without a flag, which starts at
  22.13.0 (23.4.0 in the 23 line). The installer checks this before it changes anything.
- **Resolution:**
  - Verify installed Node.js version: `node --version`.
  - Install or update to Node.js 22.13.0 or newer from [nodejs.org](https://nodejs.org/).
  - To install without Graph, use the `minimal` preset, or `custom` with the components you want.
  - Ensure the Node.js installation directory is on the system or user `PATH`.

### PowerShell 7 missing
- **Symptom:** The installer stops with `Afyx Usage Intelligence requires PowerShell 7`. Nothing was changed.
- **Cause:** `recommended` and `full` include the usage tracker when Codex is a selected provider, and the tracker runs on PowerShell 7 only.
- **Resolution:**
  - Install [PowerShell 7](https://aka.ms/powershell) and run the command again; run `.\install.ps1` in `pwsh`.
  - Or use `-Preset minimal`, or `custom` with the components you want.

### Codex CLI detected as VS Code extension only
- **Symptom:** The installer reports `A VS Code extension does not provide native MCP configuration.`
- **Cause:** Automatic MCP registration requires `codex.exe` or `codex.cmd` CLI on `PATH`. The VS Code extension does not provide headless MCP configuration CLI tooling.
- **Resolution:**
  - Install the native Codex CLI tool.
  - Or skip Codex provider MCP registration using `-SkipProviderConfiguration`.

### Graph cannot be built from source
- **Symptom:** Installation stops with `BUILD_ONLY: local fallback requires a validated Git checkout.`
- **Cause:** The source folder is not a Git checkout, or Git is missing. When building Afyx Graph without a pre-existing release archive, the installer extracts a clean commit tree via `git archive` and `tar` to prevent uncommitted local changes from polluting the artifact.
- **Resolution:**
  - Ensure Git for Windows is installed (it includes both `git.exe` and `tar.exe` in `C:\Program Files\Git\usr\bin`).
  - Or install Graph from a verified archive that has its `SHA256SUMS` beside it: `.\scripts\install-afyx-graph.ps1 -ArchivePath <path>`.

---

## 2. Artifact and Release Cache Issues

### Afyx Graph release archive not found or revision mismatch
- **Symptom:** The `AfyxSetup.exe` builder stops with `Afyx Graph win32 release artifact not found`. The warning `Ignoring valid but stale local release cache` needs no action: the installer goes on and builds from source.
- **Cause:** The release zip `afyx-graph-win32-x64.zip` in `afyx-graph\engine\release\` is missing, corrupted, or built from a different Git revision than requested.
- **Resolution:**
  - Build the Graph engine release archive in Git Bash:
    ```bash
    cd afyx-graph/engine
    npm ci
    bash scripts/build-bundle.sh win32-x64
    (cd release && sha256sum afyx-graph-win32-x64.zip > SHA256SUMS)
    ```
  - Verify that `afyx-graph-win32-x64.zip` and `SHA256SUMS` exist in `afyx-graph\engine\release\`.

### Mandatory capability contract preflight failure
- **Symptom:** Builder fails with `Required capability contracts directory missing: scripts\contracts`.
- **Cause:** Fail-closed preflight (AFYX-304) requires `afyx-capability-request-v1.schema.json` and `afyx-capability-result-v1.schema.json` to ensure host-bridge productization integrity.
- **Resolution:**
  - Ensure `scripts/contracts/` contains valid schema definitions.
  - Do not bypass this check; packaging requires authoritative capability contracts.

---

## 3. Ownership and Integrity Conflicts

### Unknown or foreign ownership detected (`FOREIGN_EXISTS` / `AMBIGUOUS`)
- **Symptom:** Installer aborts with `Desired-state plan is blocked before mutation: <component>:UNVERIFIED:USER`.
- **Cause:** A file or skill exists in the destination root that was not installed by Afyx or has conflicting provenance metadata.
- **Resolution:**
  - The installer enforces fail-closed isolation and will never overwrite unowned third-party files.
  - Inspect the destination directory. If you intentionally wish to adopt the file, back it up first, remove it, or use custom component targeting.

### Modified Afyx-owned component (`AFYX_OWNED_MODIFIED`)
- **Symptom:** Installer reports that an owned component has been modified locally.
- **Resolution:**
  - Re-running the installer with `-Preset` or `-ComponentAction <id>=repair` safely archives the modified version to `$env:AFYX_BACKUP_ROOT` before restoring the canonical version. After `-ComponentAction`, run `install` with your preset once so that `update` keeps working.

---

## 4. Interrupted Operations and Rollback

### Restoring from automatic backups
- **Location:** By default, backups are archived in `~/.afyx/backups/<component-id>/<timestamp>-<hash>/` (or `$env:AFYX_BACKUP_ROOT`).
- **Procedure:**
  1. Inspect the backup directory:
     ```powershell
     Get-ChildItem -Path "$env:USERPROFILE\.afyx\backups" -Recurse
     ```
  2. Verify ownership metadata in the candidate backup before manual restoration.
  3. To re-apply clean canonical state, run:
     ```powershell
     .\install.ps1 -Preset recommended -Confirm:$false
     ```

### Staged atomic transaction cleanup
- **Symptom:** Stale `.stage-*` or `.backup-*` directories remain in runtime roots.
- **Cause:** A hard crash or power interruption during file copy.
- **Resolution:**
  - They are not removed automatically. Run verification first:
     ```powershell
     .\verify.ps1 -Preset recommended
     ```
  - When it passes, delete the leftover directories by hand.
