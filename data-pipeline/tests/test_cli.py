from __future__ import annotations

import json
import os
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

from run_fixture import create_source_run


class CliTests(unittest.TestCase):
    def test_validate_and_write_inventory(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = create_source_run(root)
            output = root / "inventory.json"

            validated = self._run("validate-run", "--run-dir", str(run))
            self.assertEqual(validated.returncode, 0, validated.stderr)
            self.assertIn("Valid completed GAPH source run", validated.stdout)

            inspected = self._run(
                "inspect-run",
                "--run-dir",
                str(run),
                "--output",
                str(output),
            )
            self.assertEqual(inspected.returncode, 0, inspected.stderr)
            self.assertEqual(json.loads(output.read_text())["run_id"], run.name)
            self.assertEqual(list(root.glob(".inventory.json.*.tmp")), [])

    def test_invalid_run_has_clean_exit_code(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            result = self._run(
                "validate-run", "--run-dir", str(Path(directory) / "missing")
            )

            self.assertEqual(result.returncode, 2)
            self.assertIn("Source run directory not found", result.stderr)
            self.assertNotIn("Traceback", result.stderr)

    def test_build_release_command_publishes_verified_tables(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = create_source_run(root / "source", include_vep=False)
            releases = root / "releases"

            result = self._run(
                "build-release",
                "--run-dir",
                str(run),
                "--releases-dir",
                str(releases),
                "--release-id",
                "cli-release",
                "--tile-size-bp",
                "100",
                "--threads",
                "2",
                "--memory-limit-gib",
                "0.125",
                "--max-temp-gib",
                "1",
            )

            self.assertEqual(result.returncode, 0, result.stderr)
            release = releases / "cli-release"
            self.assertIn(str(release.resolve()), result.stdout)
            manifest = json.loads((release / "manifest.json").read_text())
            self.assertEqual(manifest["status"], "complete")
            self.assertEqual(
                {table["name"] for table in manifest["tables"]},
                {
                    "genes",
                    "variants",
                    "gene_variants",
                    "annotations",
                    "strategy_evidence",
                    "ortholog_support",
                },
            )

    def test_build_cumulative_release_command_publishes_catalogs(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = create_source_run(root / "source", include_vep=False)
            shard = root / "shards/cli-shard"
            built = self._run(
                "build-release",
                "--run-dir", str(run),
                "--releases-dir", str(root / "shards"),
                "--release-id", "cli-shard",
                "--tile-size-bp", "100",
                "--memory-limit-gib", "0.125",
            )
            self.assertEqual(built.returncode, 0, built.stderr)

            result = self._run(
                "build-cumulative-release",
                "--shard-dir", str(shard),
                "--releases-dir", str(root / "releases"),
                "--release-id", "cli-cumulative",
            )

            self.assertEqual(result.returncode, 0, result.stderr)
            manifest = json.loads(
                (root / "releases/cli-cumulative/manifest.json").read_text()
            )
            self.assertEqual(manifest["schema_version"], 2)
            self.assertEqual(
                {catalog["name"] for catalog in manifest["catalogs"]},
                {"genes", "partitions"},
            )

    @staticmethod
    def _run(*arguments: str) -> subprocess.CompletedProcess[str]:
        source = Path(__file__).resolve().parents[1] / "src"
        environment = os.environ.copy()
        environment["PYTHONPATH"] = str(source)
        return subprocess.run(
            [sys.executable, "-m", "gaph_browser_data.cli", *arguments],
            text=True,
            capture_output=True,
            env=environment,
            check=False,
        )


if __name__ == "__main__":
    unittest.main()
