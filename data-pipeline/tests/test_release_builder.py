from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import duckdb

from gaph_browser_data.errors import ReleaseBuildError
from gaph_browser_data.release_builder import GIB, BuildConfig, build_release
from gaph_browser_data.source_run import REQUIRED_TABLES
from run_fixture import create_source_run, rewrite_table


class ReleaseBuilderTests(unittest.TestCase):
    def test_builds_verified_release_with_canonical_indel_alleles(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = create_source_run(root / "source", include_vep=False)
            releases = root / "releases"

            release = build_release(
                run_dir=run,
                releases_dir=releases,
                release_id="test-release",
                config=_test_config(),
            )

            self.assertEqual(release, (releases / "test-release").resolve())
            self.assertFalse((releases / "test-release.partial").exists())
            manifest = json.loads((release / "manifest.json").read_text())
            tables = {table["name"]: table for table in manifest["tables"]}
            self.assertEqual(tables["genes"]["row_count"], 2)
            self.assertEqual(tables["variants"]["row_count"], 2)
            self.assertEqual(tables["gene_variants"]["row_count"], 3)
            self.assertEqual(tables["annotations"]["row_count"], 3)
            self.assertEqual(tables["strategy_evidence"]["row_count"], 3)
            self.assertEqual(tables["ortholog_support"]["row_count"], 4)
            self.assertEqual(tables["variants"]["file_count"], 2)
            self.assertEqual(manifest["builder"]["duckdb_version"], "1.5.5")
            self.assertEqual(
                manifest["source"]["sources"]["target_assembly"]["accession"],
                "GCF_000001405.40",
            )
            self.assertEqual(
                manifest["source"]["strategies"],
                ["minimap2_asm20", "nucmer"],
            )
            schema = json.loads(
                (
                    Path(__file__).resolve().parents[2]
                    / "packages/contracts/release-manifest.schema.json"
                ).read_text()
            )
            self.assertEqual(set(manifest), set(schema["required"]))
            self.assertEqual(
                set(tables),
                {
                    "genes",
                    "variants",
                    "gene_variants",
                    "annotations",
                    "strategy_evidence",
                    "ortholog_support",
                },
            )
            self.assertTrue(manifest["capabilities"]["annotations"])
            self.assertTrue(manifest["capabilities"]["strategy_evidence"])
            self.assertTrue(manifest["capabilities"]["exact_taxon_support"])

            with duckdb.connect() as connection:
                indel = connection.execute(
                    """
                    SELECT ref, alt
                    FROM read_parquet(?, hive_partitioning = false)
                    WHERE variant_key = '2:200:>A'
                    """,
                    [str(release / "variants/**/*.parquet")],
                ).fetchone()
            self.assertEqual(indel, ("", "A"))

            with duckdb.connect() as connection:
                annotation = connection.execute(
                    """
                    SELECT clinvar_sig, clinvar_review_stars, gnomad_af
                    FROM read_parquet(?, hive_partitioning = false)
                    WHERE variant_key = '1:100:A>G' AND gene_id = '1'
                    """,
                    [str(release / "annotations/**/*.parquet")],
                ).fetchone()
                strategy = connection.execute(
                    """
                    SELECT strategy, alt_support_ortholog_count,
                           site_aligned_ortholog_count
                    FROM read_parquet(?, hive_partitioning = false)
                    WHERE variant_key = '1:100:A>G' AND gene_id = '1'
                    """,
                    [str(release / "strategy_evidence/**/*.parquet")],
                ).fetchone()
                orthologs = connection.execute(
                    """
                    SELECT strategy, ortholog_gene_id, taxname, support_row_count
                    FROM read_parquet(?, hive_partitioning = false)
                    WHERE variant_key = '1:100:A>G' AND gene_id = '1'
                    ORDER BY ortholog_gene_id
                    """,
                    [str(release / "ortholog_support/**/*.parquet")],
                ).fetchall()
            self.assertEqual(annotation, ("Pathogenic", 2, 0.00025))
            self.assertEqual(strategy, ("minimap2_asm20", 2, 3))
            self.assertEqual(
                orthologs,
                [
                    ("minimap2_asm20", "101", "Synthetic species", 1),
                    ("minimap2_asm20", "102", "Second species", 1),
                ],
            )

    def test_builds_deletion_with_empty_alt(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = create_source_run(
                root / "source",
                include_vep=False,
                indel_variant_key="2:200:T>",
                indel_event_type="del",
            )

            release = build_release(
                run_dir=run,
                releases_dir=root / "releases",
                release_id="empty-alt",
                config=_test_config(),
            )

            with duckdb.connect() as connection:
                indel = connection.execute(
                    """
                    SELECT ref, alt
                    FROM read_parquet(?, hive_partitioning = false)
                    WHERE variant_key = '2:200:T>'
                    """,
                    [str(release / "variants/**/*.parquet")],
                ).fetchone()
            self.assertEqual(indel, ("T", ""))

    def test_does_not_overwrite_existing_release(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = create_source_run(root / "source", include_vep=False)
            releases = root / "releases"
            build_release(
                run_dir=run,
                releases_dir=releases,
                release_id="immutable",
                config=_test_config(),
            )

            with self.assertRaisesRegex(ReleaseBuildError, "already exists"):
                build_release(
                    run_dir=run,
                    releases_dir=releases,
                    release_id="immutable",
                    config=_test_config(),
                )

    def test_invalid_variant_leaves_only_partial_release(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = create_source_run(root / "source", include_vep=False)
            releases = root / "releases"
            rewrite_table(
                run / "annotation/variant_annotations.tsv.gz",
                REQUIRED_TABLES[6].required_columns,
                [
                    {
                        "variant_key": "not-a-variant",
                        "gene_id": "1",
                        "event_type": "snv",
                    },
                    {
                        "variant_key": "1:100:A>G",
                        "gene_id": "2",
                        "event_type": "snv",
                    },
                    {
                        "variant_key": "2:200:>A",
                        "gene_id": "2",
                        "event_type": "ins",
                    },
                ],
            )

            with self.assertRaisesRegex(ReleaseBuildError, "invalid variant contexts"):
                build_release(
                    run_dir=run,
                    releases_dir=releases,
                    release_id="invalid",
                    config=_test_config(),
                )

            self.assertFalse((releases / "invalid").exists())
            self.assertTrue((releases / "invalid.partial").is_dir())
            self.assertFalse((releases / "invalid.partial/manifest.json").exists())

    def test_rejects_exact_support_that_disagrees_with_strategy_totals(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            run = create_source_run(root / "source", include_vep=False)
            source = run / "annotation/variant_ortholog_support/part-00000.parquet"
            changed = source.with_name("changed.parquet")
            with duckdb.connect() as connection:
                connection.execute(
                    "COPY (SELECT * REPLACE (support_row_count + 1 AS "
                    f"support_row_count) FROM read_parquet('{source}')) TO "
                    f"'{changed}' (FORMAT parquet, COMPRESSION zstd)",
                )
            source.unlink()
            changed.replace(source)

            with self.assertRaisesRegex(
                ReleaseBuildError,
                "does not reconcile with strategy evidence",
            ):
                build_release(
                    run_dir=run,
                    releases_dir=root / "releases",
                    release_id="inconsistent-support",
                    config=_test_config(),
                )


def _test_config() -> BuildConfig:
    return BuildConfig(
        tile_size_bp=100,
        threads=2,
        memory_limit_bytes=128 * 1024**2,
        max_temp_bytes=GIB,
        row_group_size=2_048,
    )


if __name__ == "__main__":
    unittest.main()
