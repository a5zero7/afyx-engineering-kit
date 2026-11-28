#!/usr/bin/env python3
"""Offline deterministic evaluation-integrity tests for Batch 04 (N14 & N15).

Uses only synthetic traces and local temporary fixtures. Performs ZERO live
model or benchmark invocations.
"""

from __future__ import annotations

import json
import os
import sqlite3
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parents[2]
EVAL_ROOT = ROOT / "evals"
sys.path.insert(0, str(EVAL_ROOT / "harness"))
import run  # noqa: E402


class Batch04EvalIntegrityTests(unittest.TestCase):
    def test_n14_activation_evidence_recognizes_canonical_afyx_skill_frontmatter(self) -> None:
        synthetic_stdout = "\n".join([
            json.dumps({
                "type": "item.completed",
                "item": {
                    "type": "command_execution",
                    "command": "cat .agents/skills/efficient-coding/SKILL.md",
                    "status": "completed",
                    "exit_code": 0,
                    "aggregated_output": "---\nname: afyx-efficient-coding\nversion: 1.2.2\n---\n",
                },
            }),
            json.dumps({
                "type": "item.completed",
                "item": {
                    "type": "command_execution",
                    "command": "cat .agents/skills/odoo-engineering/SKILL.md",
                    "status": "completed",
                    "exit_code": 0,
                    "aggregated_output": "---\nname: afyx-odoo-engineering\nversion: 1.2.0\n---\n",
                },
            }),
        ])
        parsed = run.parse_events(synthetic_stdout)
        ev = run.activation_evidence(parsed, ["efficient-coding", "odoo-engineering"])
        self.assertTrue(ev["efficient-coding"]["successful_skill_md_read"])
        self.assertEqual(ev["efficient-coding"]["state"], "SKILL_MD_READ_OBSERVED")
        self.assertTrue(ev["odoo-engineering"]["successful_skill_md_read"])
        self.assertEqual(ev["odoo-engineering"]["state"], "SKILL_MD_READ_OBSERVED")

    def test_n14_dimensions_separate_functional_pass_from_zero_activation(self) -> None:
        # Configured Graph treatment with 0 MCP calls must NEVER claim attributable utility
        dims = run.classify_evaluation_dimensions(
            capabilities={"graph": True, "ace": False, "forge": False},
            active_skills=["efficient-coding"],
            observed_skill_reads=["efficient-coding"],
            activation={"efficient-coding": {"skill_md_read_attempted": True, "state": "SKILL_MD_READ_OBSERVED"}},
            mcp_activity=[],
            functional_correctness="PASS",
            measurement_coverage="COMPLETE",
            graph_index_readiness={"ready": False, "status": "MISSING_INDEX"},
        )
        self.assertEqual(dims["functional_correctness"], "PASS")
        self.assertEqual(dims["treatment_availability"]["status"], "DEGRADED_OR_UNAVAILABLE")
        self.assertEqual(dims["actual_capability_activation"]["status"], "NOT_ACTIVATED")
        self.assertEqual(dims["attributable_utility"], "INCONCLUSIVE_ZERO_ACTIVATION")

        # When MCP tool actually runs and index is ready, utility is attributable
        dims_active = run.classify_evaluation_dimensions(
            capabilities={"graph": True, "ace": False, "forge": False},
            active_skills=["efficient-coding"],
            observed_skill_reads=["efficient-coding"],
            activation={"efficient-coding": {"skill_md_read_attempted": True, "state": "SKILL_MD_READ_OBSERVED"}},
            mcp_activity=[{"server": "afyx_graph", "tool": "afyx_graph_explore", "reported_status": "completed"}],
            functional_correctness="PASS",
            measurement_coverage="COMPLETE",
            graph_index_readiness={"ready": True, "status": "READY", "node_count": 42},
        )
        self.assertEqual(dims_active["treatment_availability"]["status"], "VERIFIED_AVAILABLE")
        self.assertEqual(dims_active["actual_capability_activation"]["status"], "ACTIVATED")
        self.assertEqual(dims_active["attributable_utility"], "ATTRIBUTABLE_OBSERVED")

    def test_n14_verify_graph_index_readiness_detects_missing_empty_mismatched_and_ready(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            missing = run.verify_graph_index_readiness(work)
            self.assertFalse(missing["ready"])
            self.assertEqual(missing["status"], "MISSING_INDEX")

            db_dir = work / ".afyx-graph"
            db_dir.mkdir(parents=True)
            db_path = db_dir / "index.db"
            conn = sqlite3.connect(str(db_path))
            conn.execute("CREATE TABLE nodes (id TEXT PRIMARY KEY)")
            conn.execute("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT)")
            conn.commit()
            conn.close()
            empty = run.verify_graph_index_readiness(work)
            self.assertFalse(empty["ready"])
            self.assertEqual(empty["status"], "CORRUPT_OR_EMPTY")

            conn = sqlite3.connect(str(db_path))
            conn.execute("INSERT INTO nodes (id) VALUES ('n1')")
            conn.execute("INSERT INTO meta (key, value) VALUES ('extraction_version', '29')")
            conn.execute("INSERT INTO meta (key, value) VALUES ('project_root', ?)", (str(work.parent),))
            conn.commit()
            conn.close()
            mismatched = run.verify_graph_index_readiness(work)
            self.assertFalse(mismatched["ready"])
            self.assertEqual(mismatched["status"], "STALE_OR_MISMATCHED")

            conn = sqlite3.connect(str(db_path))
            conn.execute("UPDATE meta SET value = ? WHERE key = 'project_root'", (str(work.resolve()),))
            conn.commit()
            conn.close()
            ready = run.verify_graph_index_readiness(work)
            self.assertTrue(ready["ready"])
            self.assertEqual(ready["status"], "READY")
            self.assertEqual(ready["extraction_version"], "29")
            self.assertEqual(ready["node_count"], 1)

    def test_n15_isolated_validation_strips_host_secrets_and_fails_closed_when_strict_posix_missing_bwrap(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            work = Path(tmp)
            secret_env = {
                "OPENAI_API_KEY": "sk-secret-do-not-leak-12345",
                "GITHUB_TOKEN": "ghp_secret_token_99999",
                "CODEX_AUTH_TOKEN": "codex-secret-token",
            }
            with mock.patch.dict(os.environ, secret_env, clear=False):
                val = run.run_isolated_validation(
                    [
                        sys.executable,
                        "-c",
                        "import os, json; print(json.dumps({k: os.environ.get(k) for k in ('OPENAI_API_KEY','GITHUB_TOKEN','CODEX_AUTH_TOKEN','AFYX_VALIDATION_ISOLATED','PYTHONNOUSERSITE')}))",
                    ],
                    work,
                    timeout=15,
                )
            self.assertEqual(val["returncode"], 0)
            payload = json.loads(val["output"].strip())
            self.assertIsNone(payload["OPENAI_API_KEY"])
            self.assertIsNone(payload["GITHUB_TOKEN"])
            self.assertIsNone(payload["CODEX_AUTH_TOKEN"])
            self.assertEqual(payload["AFYX_VALIDATION_ISOLATED"], "1")
            self.assertEqual(payload["PYTHONNOUSERSITE"], "1")
            self.assertTrue(val["isolation"]["env_allowlisted"])

            # Strict POSIX sandbox must fail closed if bwrap is unavailable
            with mock.patch.object(run.shutil, "which", return_value=None):
                with self.assertRaisesRegex(RuntimeError, "VALIDATION_ISOLATION_UNAVAILABLE"):
                    run.run_isolated_validation(
                        [sys.executable, "-c", "print(1)"],
                        work,
                        timeout=10,
                        require_os_sandbox=True,
                        platform_name="posix",
                    )


if __name__ == "__main__":
    unittest.main()
