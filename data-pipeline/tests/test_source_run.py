from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

from gaph_browser_data.errors import RunValidationError
from gaph_browser_data.source_run import inspect_source_run
from run_fixture import create_source_run, rewrite_table


class SourceRunTests(unittest.TestCase):
    def test_inventory_is_portable_and_reports_capabilities(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            run = create_source_run(Path(directory), gnomad_failures=3)

            inventory = inspect_source_run(run)

            self.assertEqual(inventory["run_id"], "synthetic_run")
            self.assertEqual(inventory["counts"]["input_gene_count"], 2)
            self.assertEqual(inventory["counts"]["variant_context_count"], 3)
            self.assertEqual(inventory["quality"]["gnomad_region_failure_count"], 3)
            self.assertEqual(inventory["sources"]["vep"]["release"], "116")
            self.assertTrue(inventory["capabilities"]["bulk_vep"])
            self.assertTrue(inventory["capabilities"]["taxonomy_summary"])
            self.assertTrue(inventory["capabilities"]["exact_taxon_support"])
            self.assertEqual(inventory["counts"]["variant_ortholog_support_count"], 4)
            self.assertIn(
                "gnomad_region_failure_count",
                {warning["code"] for warning in inventory["warnings"]},
            )
            serialized = json.dumps(inventory)
            self.assertNotIn(str(run.parent), serialized)
            self.assertTrue(
                all(
                    not table["relative_path"].startswith("/")
                    for table in inventory["tables"]
                )
            )

    def test_optional_outputs_are_declared_unavailable(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            run = create_source_run(
                Path(directory),
                include_optional=False,
                include_vep=False,
                include_exact_support=False,
            )

            inventory = inspect_source_run(run)

            self.assertFalse(inventory["capabilities"]["bulk_vep"])
            self.assertFalse(inventory["capabilities"]["taxonomy_summary"])
            self.assertFalse(inventory["capabilities"]["exact_taxon_support"])
            self.assertEqual(len(inventory["tables"]), 9)

    def test_exact_support_count_mismatch_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            run = create_source_run(Path(directory))
            manifest_path = run / "annotation/manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["variant_ortholog_support_count"] += 1
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

            with self.assertRaisesRegex(RunValidationError, "row count"):
                inspect_source_run(run)

    def test_incomplete_run_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            run = create_source_run(Path(directory))
            manifest_path = run / "run_manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest.update(status="failed", success=False, exit_status=1)
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

            with self.assertRaisesRegex(RunValidationError, "status='complete'"):
                inspect_source_run(run)

    def test_missing_required_column_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            run = create_source_run(Path(directory), include_vep=False)
            table = run / "annotation/variant_strategy_support.tsv.gz"
            rewrite_table(table, ["variant_key", "gene_id", "strategy"])

            with self.assertRaisesRegex(
                RunValidationError, "alt_support_row_count, alt_support_ortholog_count"
            ):
                inspect_source_run(run)

    def test_wrong_target_assembly_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            run = create_source_run(Path(directory))
            manifest_path = run / "fetch/manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["target_assembly_accession"] = "GCF_000001405.39"
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

            with self.assertRaisesRegex(
                RunValidationError, "Unsupported target assembly"
            ):
                inspect_source_run(run)

    def test_vep_row_count_mismatch_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            run = create_source_run(Path(directory))
            manifest_path = run / "analytics/vep_consequences/manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["row_count"] = 10
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

            with self.assertRaisesRegex(RunValidationError, "VEP row count"):
                inspect_source_run(run)

    def test_half_written_vep_artifact_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            run = create_source_run(Path(directory))
            (run / "analytics/vep_consequences/manifest.json").unlink()

            with self.assertRaisesRegex(
                RunValidationError, "Bulk VEP output is incomplete"
            ):
                inspect_source_run(run)

    def test_relocated_vep_artifact_is_accepted_by_file_size(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            run = create_source_run(Path(directory))

            inventory = inspect_source_run(run)

            self.assertTrue(inventory["capabilities"]["bulk_vep"])

    def test_changed_vep_output_is_rejected(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            run = create_source_run(Path(directory))
            manifest_path = run / "analytics/vep_consequences/manifest.json"
            manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
            manifest["output"]["size_bytes"] += 1
            manifest_path.write_text(json.dumps(manifest), encoding="utf-8")

            with self.assertRaisesRegex(
                RunValidationError, "Bulk VEP output size changed"
            ):
                inspect_source_run(run)


if __name__ == "__main__":
    unittest.main()
