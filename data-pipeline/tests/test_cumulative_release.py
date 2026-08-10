from __future__ import annotations

import json
import tempfile
import unittest
from pathlib import Path

import duckdb

from gaph_browser_data.cumulative_release import build_cumulative_release
from gaph_browser_data.errors import ReleaseBuildError
from gaph_browser_data.release_builder import GIB, BuildConfig, build_release
from run_fixture import create_source_run


class CumulativeReleaseTests(unittest.TestCase):
    def test_builds_catalog_for_two_disjoint_shards(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            shards = root / "shards"
            first = self._build_shard(root, shards, "run-a", 0)
            second = self._build_shard(root, shards, "run-b", 10)

            release = build_cumulative_release(
                shard_dirs=[first, second],
                releases_dir=root / "releases",
                release_id="release-002",
            )

            manifest = json.loads((release / "manifest.json").read_text())
            self.assertEqual(manifest["schema_version"], 2)
            self.assertEqual(manifest["counts"]["source_run_count"], 2)
            self.assertEqual(manifest["counts"]["target_gene_count"], 4)
            self.assertEqual(
                [shard["shard_id"] for shard in manifest["shards"]],
                ["run-a", "run-b"],
            )
            with duckdb.connect() as connection:
                genes = connection.execute(
                    "SELECT gene_id, shard_id FROM read_parquet(?) ORDER BY gene_id",
                    [str(release / "genes.parquet")],
                ).fetchall()
                partitions = connection.execute(
                    "SELECT count(*) FROM read_parquet(?)",
                    [str(release / "partitions.parquet")],
                ).fetchone()[0]
                support_partitions = connection.execute(
                    "SELECT count(*) FROM read_parquet(?) "
                    "WHERE table_name = 'ortholog_support'",
                    [str(release / "partitions.parquet")],
                ).fetchone()[0]
            self.assertEqual(
                genes,
                [
                    ("1", "run-a"),
                    ("11", "run-b"),
                    ("12", "run-b"),
                    ("2", "run-a"),
                ],
            )
            self.assertGreater(partitions, 0)
            self.assertGreater(support_partitions, 0)

    def test_rejects_overlapping_genes_without_publishing(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            shards = root / "shards"
            first = self._build_shard(root, shards, "run-a", 0)
            second = self._build_shard(root, shards, "run-b", 0)

            with self.assertRaisesRegex(ReleaseBuildError, "Gene IDs overlap"):
                build_cumulative_release(
                    shard_dirs=[first, second],
                    releases_dir=root / "releases",
                    release_id="conflict",
                )
            self.assertFalse((root / "releases/conflict").exists())

    def test_extends_a_release_without_mutating_it(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            shards = root / "shards"
            first = self._build_shard(root, shards, "run-a", 0)
            release_a = build_cumulative_release(
                shard_dirs=[first],
                releases_dir=root / "releases",
                release_id="release-a",
            )
            original = (release_a / "manifest.json").read_bytes()
            second = self._build_shard(root, shards, "run-b", 10)

            release_b = build_cumulative_release(
                shard_dirs=[second],
                base_release=release_a,
                releases_dir=root / "releases",
                release_id="release-b",
            )

            self.assertEqual((release_a / "manifest.json").read_bytes(), original)
            manifest = json.loads((release_b / "manifest.json").read_text())
            self.assertEqual(
                [shard["shard_id"] for shard in manifest["shards"]],
                ["run-a", "run-b"],
            )

    @staticmethod
    def _build_shard(
        root: Path, shards: Path, shard_id: str, gene_id_offset: int
    ) -> Path:
        run = create_source_run(
            root / "source",
            run_name=shard_id,
            gene_id_offset=gene_id_offset,
            include_vep=False,
        )
        return build_release(
            run_dir=run,
            releases_dir=shards,
            release_id=shard_id,
            config=BuildConfig(
                tile_size_bp=100,
                threads=2,
                memory_limit_bytes=128 * 1024**2,
                max_temp_bytes=GIB,
                row_group_size=2_048,
            ),
        )


if __name__ == "__main__":
    unittest.main()
