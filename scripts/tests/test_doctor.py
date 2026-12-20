#!/usr/bin/env python3
"""Deterministic tests for the read-only Afyx doctor (PowerShell and Bash).

Synthetic skills roots and projects only: no network, no model, and no real
install is inspected beyond the machine facts (Codex/Git/Python) the doctor is
designed to report. Overall READY/NOT READY is asserted structurally (it must
agree with the presence of FAIL lines) because CI hosts have no Codex CLI.
"""

from __future__ import annotations

import json
import hashlib
import os
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
PS_DOCTOR = ROOT / "scripts" / "afyx-doctor.ps1"
SH_DOCTOR = ROOT / "scripts" / "afyx-doctor.sh"
SQLITE_HEADER = b"SQLite format 3\x00" + b"\x00" * 84


def write(path: Path, text: str) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


def snapshot(*roots: Path) -> str:
    digest = hashlib.sha256()
    for root in roots:
        for path in sorted(root.rglob("*")):
            if path.is_file() and ".git" not in path.parts:
                digest.update(path.relative_to(root).as_posix().encode())
                digest.update(path.read_bytes())
    return digest.hexdigest()


def run_bash(skills: Path, project: Path, env: dict[str, str] | None = None) -> tuple[int, str]:
    bash = shutil.which("bash")
    if not bash:
        return -1, ""
    done = subprocess.run([bash, str(SH_DOCTOR), "--skills-root", skills.as_posix(), "--project", project.as_posix()], capture_output=True, encoding="utf-8", errors="replace", env=env)
    return done.returncode, done.stdout


def run_pwsh(skills: Path, project: Path) -> tuple[int, str]:
    pwsh = shutil.which(os.environ["AFYX_TEST_POWERSHELL"]) if "AFYX_TEST_POWERSHELL" in os.environ else shutil.which("pwsh") or shutil.which("powershell")
    if not pwsh:
        return -1, ""
    # Force UTF-8 for this child process only, so the report decodes identically on every host.
    command = (
        "[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); "
        f"& '{PS_DOCTOR}' -SkillsRoot '{skills}' -ProjectPath '{project}'; exit $LASTEXITCODE"
    )
    done = subprocess.run([pwsh, "-NoProfile", "-NonInteractive", "-Command", command], capture_output=True, encoding="utf-8", errors="replace")
    return done.returncode, done.stdout


class DoctorTests(unittest.TestCase):
    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        base = Path(self._tmp.name)
        self.skills, self.project = base / "skills", base / "project"
        self.skills.mkdir()
        self.project.mkdir()

    def tearDown(self) -> None:
        self._tmp.cleanup()

    def doctors(self) -> dict[str, tuple[int, str]]:
        results = {"bash": run_bash(self.skills, self.project), "pwsh": run_pwsh(self.skills, self.project)}
        active = {name: value for name, value in results.items() if value[0] != -1}
        self.assertTrue(active, "neither bash nor PowerShell is available")
        return active

    def install_core(self) -> None:
        for name in ("afyx-efficient-coding", "afyx-odoo-engineering"):
            shutil.copytree(ROOT / "skills" / name, self.skills / name)

    def git_project(self) -> str:
        subprocess.run(["git", "init", "-q", str(self.project)], check=True)
        write(self.project / "app.py", "print('hello')\n")
        env = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]
        subprocess.run(["git", "-C", str(self.project), "add", "."], check=True)
        subprocess.run(["git", "-C", str(self.project), *env, "commit", "-q", "-m", "init"], check=True)
        return subprocess.run(["git", "-C", str(self.project), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()

    def policy(self, prefix: str) -> str:
        """The engine's gitPolicyFingerprint, computed independently: sha256 of info/exclude and config."""
        git_dir = self.project / prefix / ".git"
        digest = lambda f: hashlib.sha256(f.read_bytes()).hexdigest() if f.is_file() else "-"
        return f"{digest(git_dir / 'info' / 'exclude')}:{digest(git_dir / 'config')}"

    def index(self, head: str | None, header: bytes = SQLITE_HEADER, meta: bool = True, tracked_clean: bool = True,
              embedded: dict[str, str] | None = {}, gitlinks: int | None = 0, policy: bool = True,
              layout: str = "engine", writer_generation: object = "g2") -> None:
        state = self.project / ".afyx-graph"
        state.mkdir(exist_ok=True)
        (state / "afyx-graph.db").write_bytes(header)
        if meta:
            record = {"schema_version": 1, "indexed_at": "2026-01-01T00:00:00Z", "git_head": head, "tracked_clean": tracked_clean}
            if writer_generation is not None:
                record["writer_generation"] = writer_generation
            if embedded is not None:
                record["embedded_git_heads"] = embedded
                if policy:
                    record["embedded_git_policy"] = {prefix: self.policy(prefix) for prefix in embedded}
            if gitlinks is not None:
                record["gitlinks"] = gitlinks
            if layout == "engine":
                # Same layout the engine writes (JSON.stringify(record, null, 2)).
                text = json.dumps(record, indent=2) + "\n"
            elif layout == "minified":
                text = json.dumps(record, separators=(",", ":"))
            elif layout == "reordered":
                # Keys in reverse order, nested objects included, 4-space indent.
                flip = lambda value: {k: flip(value[k]) for k in reversed(list(value))} if isinstance(value, dict) else value
                text = json.dumps(flip(record), indent=4)
            else:
                text = layout
            write(state / "freshness.json", text)

    def embedded_repo(self, name: str = "sub") -> str:
        repo = self.project / name
        env = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]
        subprocess.run(["git", "init", "-q", str(repo)], check=True)
        write(repo / "lib.py", "VALUE = 1\n")
        subprocess.run(["git", "-C", str(repo), "add", "."], check=True)
        subprocess.run(["git", "-C", str(repo), *env, "commit", "-q", "-m", "init"], check=True)
        return subprocess.run(["git", "-C", str(repo), "rev-parse", "HEAD"], capture_output=True, text=True, check=True).stdout.strip()

    def commit_embedded(self, name: str = "sub") -> None:
        repo = self.project / name
        env = ["-c", "user.name=t", "-c", "user.email=t@example.invalid", "-c", "commit.gpgsign=false"]
        write(repo / "lib.py", "VALUE = 2\n")
        subprocess.run(["git", "-C", str(repo), *env, "commit", "-q", "-am", "next"], check=True)

    def test_missing_core_components_fail_and_exit_nonzero(self) -> None:
        for shell, (code, out) in self.doctors().items():
            self.assertEqual(code, 1, shell)
            self.assertIn("NOT READY", out, shell)
            self.assertIn("[FAIL] Afyx Efficient Coding", out, shell)
            self.assertNotIn("[FAIL] Afyx Odoo Engineering", out, shell)

    def test_healthy_core_is_reported_with_versions(self) -> None:
        self.install_core()
        for shell, (_code, out) in self.doctors().items():
            separator = "—" if shell == "bash" else "-"
            self.assertIn(f"[OK] Afyx Efficient Coding {separator} 1.2.2", out, shell)
            self.assertIn(f"[OK] Afyx Odoo Engineering {separator} 1.3.0", out, shell)
            self.assertNotIn("[FAIL] Afyx Efficient Coding", out, shell)

    def test_optional_expert_is_reported_without_affecting_core_readiness(self) -> None:
        self.install_core()
        for shell, (_code, out) in self.doctors().items():
            self.assertIn("[INFO] Afyx Engineering Expert", out, shell)
            self.assertNotIn("[FAIL] Afyx Engineering Expert", out, shell)

        shutil.copytree(ROOT / "skills" / "afyx-engineering-expert", self.skills / "afyx-engineering-expert")
        for shell, (_code, out) in self.doctors().items():
            separator = "—" if shell == "bash" else "-"
            self.assertIn(f"[OK] Afyx Engineering Expert {separator} 1.0.0", out, shell)

    def test_verdict_agrees_with_fail_lines(self) -> None:
        self.install_core()
        for shell, (code, out) in self.doctors().items():
            failed = "[FAIL]" in out
            self.assertEqual("NOT READY" in out, failed, shell)
            self.assertEqual(code, 1 if failed else 0, shell)
            if not failed:
                self.assertRegex(out, r"\nREADY( \(with warnings\))?\n", shell)

    def test_sections_are_present_in_order(self) -> None:
        self.install_core()
        for shell, (_code, out) in self.doctors().items():
            positions = [out.index(title) for title in ("CORE", "OPTIONAL", "ENVIRONMENT", "PROJECT")]
            self.assertEqual(positions, sorted(positions), shell)

    def test_graph_index_states(self) -> None:
        head = self.git_project()
        cases = []
        cases.append(("MISSING", lambda: None))
        cases.append(("INVALID", lambda: self.index(head, header=b"not a database")))
        cases.append(("UNKNOWN", lambda: self.index(head, meta=False)))
        cases.append(("FRESH", lambda: self.index(head)))

        def make_stale() -> None:
            self.index(head)
            write(self.project / "app.py", "print('changed')\n")

        cases.append(("STALE", make_stale))
        for expected, arrange in cases:
            with self.subTest(expected=expected):
                shutil.rmtree(self.project / ".afyx-graph", ignore_errors=True)
                subprocess.run(["git", "-C", str(self.project), "checkout", "-q", "--", "."], check=True)
                arrange()
                for shell, (_code, out) in self.doctors().items():
                    self.assertIn(f"Afyx Graph index: {expected}", out, f"{shell}: {out}")

    def test_embedded_repository_freshness(self) -> None:
        head = self.git_project()
        # The parent repo ignores the embedded clone, exactly like an untracked nested repo.
        write(self.project / ".git" / "info" / "exclude", "sub/\n")
        sub = self.embedded_repo()
        cases = [
            ("FRESH", "matches git HEAD", lambda: self.index(head, embedded={"sub/": sub})),
            ("UNKNOWN", "embedded repository state not recorded", lambda: self.index(head, embedded=None)),
            ("STALE", "embedded repository gone/ was removed or moved", lambda: self.index(head, embedded={"sub/": sub, "gone/": sub})),
            ("INVALID", "malformed embedded repository state", lambda: self.index(head, embedded={"../sub/": sub})),
            ("UNKNOWN", "embedded repository ignore policy not recorded", lambda: self.index(head, embedded={"sub/": sub}, policy=False)),
            ("UNKNOWN", "submodule gitlink state not recorded", lambda: self.index(head, embedded={"sub/": sub}, gitlinks=None)),
            ("UNKNOWN", "tracks submodule gitlinks", lambda: self.index(head, embedded={"sub/": sub}, gitlinks=1)),
        ]
        for expected, detail, arrange in cases:
            with self.subTest(expected=expected):
                shutil.rmtree(self.project / ".afyx-graph", ignore_errors=True)
                arrange()
                for shell, (_code, out) in self.doctors().items():
                    self.assertIn(f"Afyx Graph index: {expected}", out, f"{shell}: {out}")
                    self.assertIn(detail, out, f"{shell}: {out}")
        # An edit to the embedded info/exclude or config after the index is not FRESH (AFYX-427).
        for rel in (("info", "exclude"), ("config",)):
            with self.subTest(policy="/".join(rel)):
                self.index(head, embedded={"sub/": sub})
                target = self.project.joinpath("sub", ".git", *rel)
                original = target.read_bytes() if target.is_file() else None
                target.parent.mkdir(parents=True, exist_ok=True)
                target.write_bytes((original or b"") + b"lib.py\n" if rel[0] == "info" else (original or b"") + b"[afyx]\n\tprobe = 1\n")
                try:
                    for shell, (_code, out) in self.doctors().items():
                        self.assertIn("Afyx Graph index: UNKNOWN", out, f"{shell}: {out}")
                        self.assertIn("info/exclude or config of embedded repository sub/ changed", out, f"{shell}: {out}")
                finally:
                    if original is None:
                        target.unlink()
                    else:
                        target.write_bytes(original)
        # A commit inside the embedded repository after the index is not FRESH.
        self.index(head, embedded={"sub/": sub})
        self.commit_embedded()
        for shell, (_code, out) in self.doctors().items():
            self.assertIn("Afyx Graph index: STALE", out, f"{shell}: {out}")
            self.assertIn("git HEAD of embedded repository sub/ changed", out, f"{shell}: {out}")

    def test_freshness_json_layout_is_not_part_of_the_contract(self) -> None:
        """Minified or reordered JSON gets the same verdicts as the engine's layout (bash parses JSON, not lines)."""
        head = self.git_project()
        write(self.project / ".git" / "info" / "exclude", "sub/\n")
        sub = self.embedded_repo()
        for layout in ("minified", "reordered"):
            cases = [
                ("FRESH", "matches git HEAD", lambda: self.index(head, embedded={"sub/": sub}, layout=layout)),
                ("FRESH", "matches git HEAD", lambda: self.index(head, layout=layout)),
                ("STALE", "uncommitted changes", lambda: self.index(head, tracked_clean=False, layout=layout)),
                ("UNKNOWN", "tracks submodule gitlinks", lambda: self.index(head, gitlinks=2, layout=layout)),
                ("UNKNOWN", "embedded repository ignore policy not recorded", lambda: self.index(head, embedded={"sub/": sub}, policy=False, layout=layout)),
                ("INVALID", "malformed embedded repository state", lambda: self.index(head, embedded={"../sub/": sub}, layout=layout)),
                ("STALE", "embedded repository gone/ was removed or moved", lambda: self.index(head, embedded={"sub/": sub, "gone/": sub}, layout=layout)),
            ]
            for expected, detail, arrange in cases:
                with self.subTest(layout=layout, expected=expected, detail=detail):
                    shutil.rmtree(self.project / ".afyx-graph", ignore_errors=True)
                    arrange()
                    for shell, (_code, out) in self.doctors().items():
                        self.assertIn(f"Afyx Graph index: {expected}", out, f"{shell}: {out}")
                        self.assertIn(detail, out, f"{shell}: {out}")
        with self.subTest(layout="not JSON"):
            self.index(head, layout='{"schema_version": 1, "git_head": ')
            for shell, (_code, out) in self.doctors().items():
                self.assertIn("Afyx Graph index: INVALID", out, f"{shell}: {out}")
                self.assertIn("freshness.json is not valid JSON", out, f"{shell}: {out}")
        with self.subTest(layout="incompatible writer_generation"):
            shutil.rmtree(self.project / ".afyx-graph", ignore_errors=True)
            self.index(head, layout=json.dumps({
                "schema_version": 1, "writer_generation": "g1", "indexed_at": "2026-01-01T00:00:00Z",
                "git_head": head, "tracked_clean": True, "gitlinks": 0, "embedded_git_heads": {},
            }))
            for shell, (_code, out) in self.doctors().items():
                self.assertIn("Afyx Graph index: UNKNOWN", out, f"{shell}: {out}")
                self.assertIn("incompatible generation", out, f"{shell}: {out}")
        # A complete record that lacks only writer_generation (AFYX-427); every other field is valid.
        for label, generation, expected, detail in [
                ("missing writer_generation", None, "UNKNOWN", "predates writer generations"),
                ("numeric writer_generation", 2, "INVALID", "invalid writer_generation"),
                ("null writer_generation", "null", "INVALID", "invalid writer_generation")]:
            with self.subTest(layout=label):
                shutil.rmtree(self.project / ".afyx-graph", ignore_errors=True)
                if generation == "null":
                    self.index(head, layout=json.dumps({"schema_version": 1, "writer_generation": None, "indexed_at": "2026-01-01T00:00:00Z",
                                                        "git_head": head, "tracked_clean": True, "gitlinks": 0, "embedded_git_heads": {},
                                                        "embedded_git_policy": {}}))
                else:
                    self.index(head, writer_generation=generation)
                for shell, (_code, out) in self.doctors().items():
                    self.assertIn(f"Afyx Graph index: {expected}", out, f"{shell}: {out}")
                    self.assertIn(detail, out, f"{shell}: {out}")

    def test_bash_doctor_fails_closed_without_node(self) -> None:
        if not shutil.which("bash"):
            self.skipTest("bash is not available")
        head = self.git_project()
        self.index(head, layout="minified")
        # PATH without any directory that holds a Node.js executable.
        has = lambda d, names: any(os.path.isfile(os.path.join(d, n)) for n in names)
        dirs = [d for d in os.environ.get("PATH", "").split(os.pathsep) if d]
        node_dirs = [d for d in dirs if has(d, ("node", "node.exe"))]
        if any(has(d, ("bash", "bash.exe", "sed", "sed.exe", "git", "git.exe")) for d in node_dirs):
            self.skipTest("Node.js shares a PATH directory with the shell tools")
        path = os.pathsep.join(d for d in dirs if d not in node_dirs)
        _code, out = run_bash(self.skills, self.project, env={**os.environ, "PATH": path})
        self.assertIn("Afyx Graph index: UNKNOWN", out, out)
        self.assertIn("cannot be read here without Node.js", out, out)

    def test_stale_when_the_index_was_built_from_uncommitted_edits(self) -> None:
        head = self.git_project()
        self.index(head, tracked_clean=False)
        for shell, (_code, out) in self.doctors().items():
            self.assertIn("Afyx Graph index: STALE", out, shell)
            self.assertIn("uncommitted changes", out, shell)

    def test_stale_when_head_moves(self) -> None:
        self.git_project()
        self.index("0" * 40)
        for shell, (_code, out) in self.doctors().items():
            self.assertIn("Afyx Graph index: STALE", out, shell)

    def test_odoo_project_version_is_reported(self) -> None:
        write(self.project / "odoo" / "release.py", "version_info = (17, 0, 0, FINAL, 0, '')\n")
        for shell, (_code, out) in self.doctors().items():
            self.assertIn("[OK] Odoo detected", out, shell)
            separator = "—" if shell == "bash" else "-"
            self.assertIn(f"[OK] Version: 17 {separator} proven by source evidence", out, shell)

    def test_conflicting_odoo_evidence_is_a_warning_not_a_guess(self) -> None:
        write(self.project / "addons" / "a" / "__manifest__.py", "{'version': '15.0.1.0.0'}\n")
        write(self.project / "addons" / "b" / "__manifest__.py", "{'version': '16.0.1.0.0'}\n")
        for shell, (_code, out) in self.doctors().items():
            separator = "—" if shell == "bash" else "-"
            self.assertIn(f"[WARN] Version {separator} conflicting evidence", out, shell)
            self.assertNotIn("[OK] Version:", out, shell)

    def test_doctor_is_read_only(self) -> None:
        self.install_core()
        head = self.git_project()
        self.index(head)
        before = snapshot(self.skills, self.project)
        self.doctors()
        self.assertEqual(before, snapshot(self.skills, self.project))


if __name__ == "__main__":
    unittest.main(verbosity=2)
