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
