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

    def test_zero_activation_treatment_cell_cannot_pass(self) -> None:
        # A treatment cell whose treatment was never invoked measured nothing.
        self.assertEqual(run.apply_treatment_validity(True, "INCONCLUSIVE_ZERO_ACTIVATION"), (False, "INVALID_NO_TREATMENT"))
        self.assertEqual(run.apply_treatment_validity(True, "ATTRIBUTABLE_OBSERVED"), (True, "VALID"))
        self.assertEqual(run.apply_treatment_validity(False, "ATTRIBUTABLE_OBSERVED"), (False, "VALID"))
        self.assertEqual(run.apply_treatment_validity(True, "NOT_APPLICABLE_BASELINE"), (True, "BASELINE"))

    def test_graph_index_build_reports_missing_cli_without_running_anything(self) -> None:
        with tempfile.TemporaryDirectory() as tmp:
            result = run.build_graph_index(Path(tmp), 5, repo_root=Path(tmp) / "no-repo")
        self.assertEqual(result, {"status": "GRAPH_CLI_MISSING", "returncode": None})

    def test_harness_provisioned_graph_state_is_not_agent_output(self) -> None:
        self.assertTrue(run.ignored_path(Path(".afyx-graph") / "index.db"))
        self.assertFalse(run.ignored_path(Path("src") / "graph.py"))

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

    def test_n15_fails_closed_without_adequate_os_isolation(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(run, "bounded_process") as process:
            for platform in ("win32", "darwin", "linux"):
                with self.subTest(platform=platform), mock.patch.object(run.sys, "platform", platform), \
                        mock.patch.object(run.shutil, "which", return_value=None):
                    with self.assertRaisesRegex(RuntimeError, "VALIDATION_ISOLATION_UNAVAILABLE"):
                        run.run_isolated_validation(["python3", "-c", "print(1)"], Path(tmp), 10)
            process.assert_not_called()

    def test_n15_rejects_bubblewrap_startup_failure(self) -> None:
        with tempfile.TemporaryDirectory() as tmp, mock.patch.object(run.sys, "platform", "linux"), \
                mock.patch.object(run.shutil, "which", return_value="/usr/bin/bwrap"), \
                mock.patch.object(run, "bounded_process", return_value={
                    "started": True, "returncode": 1, "stderr": "bwrap: namespace unavailable",
                }) as process:
            with self.assertRaisesRegex(RuntimeError, "VALIDATION_ISOLATION_UNAVAILABLE"):
                run.run_isolated_validation(["python3", "-c", "print(1)"], Path(tmp), 10)
            args = process.call_args.args[0]
            self.assertIn("--unshare-all", args)
            self.assertIn("--disable-userns", args)
            self.assertNotIn("/", args)
            self.assertEqual(process.call_count, 1)

    @unittest.skipUnless(sys.platform == "linux" and run.shutil.which("bwrap", path="/usr/bin:/bin"),
                         "requires Linux system bubblewrap")
    def test_n15_real_namespace_hides_host_data_and_network(self) -> None:
        import socket
        with tempfile.TemporaryDirectory() as tmp, socket.socket() as host:
            root = Path(tmp)
            work = root / "fixture"
            work.mkdir()
            marker = root / "synthetic-host-only.txt"
            marker.write_text("SYNTHETIC_HOST_CONTENT", encoding="utf-8")
            host.bind(("127.0.0.1", 0))
            host.listen(1)
            port = host.getsockname()[1]
            program = (
                "import os, pathlib, socket\n"
                f"assert not pathlib.Path({str(marker)!r}).exists()\n"
                "assert os.getenv('AFYX_SYNTHETIC_SECRET') is None\n"
                "assert os.path.expanduser('~') == '/tmp'\n"
                "assert not pathlib.Path('/etc/passwd').exists()\n"
                "pathlib.Path('result').write_text('sandbox write')\n"
                "try:\n"
                f"    socket.create_connection(('127.0.0.1', {port}), 1).close()\n"
                "except OSError:\n"
                "    pass\n"
                "else:\n"
                "    raise AssertionError('host loopback is reachable')\n"
            )
            with mock.patch.dict(os.environ, {"AFYX_SYNTHETIC_SECRET": "SYNTHETIC"}):
                result = run.run_isolated_validation(["python3", "-c", program], work, 15)
            self.assertEqual(result["returncode"], 0, result["output"])
            self.assertTrue(result["isolation"]["filesystem_isolated"])
            self.assertTrue(result["isolation"]["network_isolated"])
            self.assertEqual((work / "result").read_text(), "sandbox write")


    def test_confirmation_policy_enforces_declared_and_spent_capacity(self) -> None:
        plan = {"confirmation_budget": 5, "discovery_cells": [({"stage": "b7-targeted"}, "N", 1)]}
        self.assertEqual(run.campaign_confirmation_limit({}, plan), 0)
        self.assertEqual(run.campaign_confirmation_limit({"b7_budget": {"max_confirmation_invocations": 0}}, plan), 0)
        self.assertEqual(run.campaign_confirmation_limit({"b7_budget": {"max_confirmation_invocations": 8}}, plan), 5)
        with self.assertRaises(ValueError):
            run.campaign_confirmation_limit({"b7_budget": {"max_confirmation_invocations": True}}, plan)
        with tempfile.TemporaryDirectory() as tmp:
            ledger = run.CampaignBudgetLedger(Path(tmp) / "synthetic-ledger.json", 13)
            self.assertEqual(run.confirmation_slots(ledger, 0), 0)
            self.assertEqual(run.confirmation_slots(ledger, 1), 1)
            ledger.reserve("confirmation", "synthetic-cell")
            resumed = run.CampaignBudgetLedger(ledger.path, 13, resume=True)
            self.assertGreater(resumed.remaining, 0)
            self.assertEqual(run.confirmation_slots(resumed, 1), 0)


if __name__ == "__main__":
    unittest.main()
