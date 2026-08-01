"""Build and verify an immutable Parquet vertical-slice release."""

from __future__ import annotations

import hashlib
import json
import os
import re
import shutil
import tempfile
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import duckdb

from .errors import ReleaseBuildError
from .source_run import inspect_source_run


RELEASE_ID_PATTERN = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]*$")
VARIANT_KEY_PATTERN = r"^([^:]+):([0-9]+):([^>]+)>(.+)$"
GIB = 1024**3

GENE_COLUMNS = (
    ("gene_id", "VARCHAR"),
    ("symbol", "VARCHAR"),
    ("description", "VARCHAR"),
    ("gene_type", "VARCHAR"),
    ("chromosome", "VARCHAR"),
    ("genomic_accession", "VARCHAR"),
    ("start1", "BIGINT"),
    ("end1", "BIGINT"),
    ("orientation", "VARCHAR"),
    ("sequence_length", "BIGINT"),
    ("ensembl_gene_ids", "VARCHAR"),
)
VARIANT_COLUMNS = (
    ("variant_key", "VARCHAR"),
    ("chromosome", "VARCHAR"),
    ("position1", "BIGINT"),
    ("ref", "VARCHAR"),
    ("alt", "VARCHAR"),
    ("event_type", "VARCHAR"),
    ("tile_id", "BIGINT"),
)
GENE_VARIANT_COLUMNS = (
    ("variant_key", "VARCHAR"),
    ("gene_id", "VARCHAR"),
    ("chromosome", "VARCHAR"),
    ("tile_id", "BIGINT"),
)


@dataclass(frozen=True)
class BuildConfig:
    tile_size_bp: int = 5_000_000
    threads: int = 4
    memory_limit_bytes: int = 2 * GIB
    max_temp_bytes: int = 20 * GIB
    row_group_size: int = 100_000

    def validate(self) -> None:
        if self.tile_size_bp < 1:
            raise ReleaseBuildError("tile_size_bp must be >= 1")
        if self.threads < 1:
            raise ReleaseBuildError("threads must be >= 1")
        if self.memory_limit_bytes < 64 * 1024**2:
            raise ReleaseBuildError("memory_limit_bytes must be at least 64 MiB")
        if self.max_temp_bytes < 1:
            raise ReleaseBuildError("max_temp_bytes must be >= 1")
        if self.row_group_size < 2_048:
            raise ReleaseBuildError("row_group_size must be >= 2048")


def build_release(
    *,
    run_dir: Path,
    releases_dir: Path,
    release_id: str,
    config: BuildConfig | None = None,
) -> Path:
    """Validate a completed run and atomically publish its first release slice."""

    inventory = inspect_source_run(run_dir)
    try:
        return _build_release(
            run_dir=Path(run_dir),
            releases_dir=Path(releases_dir),
            release_id=release_id,
            config=config or BuildConfig(),
            source=inventory,
            expected_gene_count=inventory["counts"]["target_gene_count"],
            expected_context_count=inventory["counts"]["variant_context_count"],
            publish=True,
        )
    except ReleaseBuildError:
        raise
    except (duckdb.Error, OSError) as error:
        raise ReleaseBuildError(f"Release build failed: {error}") from error


def _build_release(
    *,
    run_dir: Path,
    releases_dir: Path,
    release_id: str,
    config: BuildConfig,
    source: dict[str, Any],
    expected_gene_count: int | None,
    expected_context_count: int | None,
    publish: bool,
) -> Path:
    """Build from an already accepted source contract.

    The private entry point exists so real legacy payloads can be benchmarked
    without weakening the production CLI completion contract.
    """

    config.validate()
    if not RELEASE_ID_PATTERN.fullmatch(release_id):
        raise ReleaseBuildError(
            "release_id must contain only letters, numbers, dots, dashes, "
            "and underscores"
        )
    if expected_gene_count is None or expected_context_count is None:
        raise ReleaseBuildError("Source manifests do not contain required row counts")

    run_dir = run_dir.expanduser().resolve()
    releases_dir = releases_dir.expanduser().resolve()
    releases_dir.mkdir(parents=True, exist_ok=True)
    final_dir = releases_dir / release_id
    partial_dir = releases_dir / f"{release_id}.partial"
    if final_dir.exists():
        raise ReleaseBuildError(f"Release already exists: {final_dir}")
    if partial_dir.exists():
        raise ReleaseBuildError(
            "Partial release already exists; inspect or remove it explicitly: "
            f"{partial_dir}"
        )

    partial_dir.mkdir()
    build_dir = partial_dir / ".build"
    spill_dir = build_dir / "spill"
    spill_dir.mkdir(parents=True)
    database_path = build_dir / "build.duckdb"
    started = time.perf_counter()

    connection = duckdb.connect(str(database_path))
    try:
        _configure_connection(connection, config, spill_dir)
        _load_source_contexts(connection, run_dir, config.tile_size_bp)
        _verify_source_contexts(
            connection,
            expected_context_count=expected_context_count,
        )
        _write_genes(connection, run_dir, partial_dir, config)
        _write_partitioned_tables(connection, partial_dir, config)
        table_manifests = _verify_release_tables(
            connection,
            partial_dir,
            expected_gene_count=expected_gene_count,
            expected_context_count=expected_context_count,
            tile_size_bp=config.tile_size_bp,
        )
    finally:
        connection.close()

    shutil.rmtree(build_dir)
    manifest = {
        "schema_version": 1,
        "release_id": release_id,
        "status": "complete",
        "created_at": datetime.now(UTC).isoformat(),
        "source": source,
        "builder": {
            "package": "gaph-browser-data",
            "package_version": "0.1.0",
            "duckdb_version": duckdb.__version__,
            "tile_size_bp": config.tile_size_bp,
            "threads": config.threads,
            "memory_limit_bytes": config.memory_limit_bytes,
            "max_temp_bytes": config.max_temp_bytes,
            "row_group_size": config.row_group_size,
            "duration_seconds": round(time.perf_counter() - started, 3),
        },
        "tables": table_manifests,
        "capabilities": {
            "genes": True,
            "variants": True,
            "gene_variants": True,
            "strategy_evidence": False,
            "annotations": False,
            "exact_taxon_support": False,
        },
    }
    _write_json_atomic(partial_dir / "manifest.json", manifest)
    if not publish:
        return partial_dir
    if final_dir.exists():
        raise ReleaseBuildError(f"Release appeared during build: {final_dir}")
    os.replace(partial_dir, final_dir)
    return final_dir


def _configure_connection(
    connection: duckdb.DuckDBPyConnection,
    config: BuildConfig,
    spill_dir: Path,
) -> None:
    connection.execute(f"SET threads = {config.threads}")
    connection.execute(f"SET memory_limit = '{config.memory_limit_bytes}B'")
    connection.execute(f"SET max_temp_directory_size = '{config.max_temp_bytes}B'")
    connection.execute(f"SET temp_directory = {_sql_literal(spill_dir)}")


def _load_source_contexts(
    connection: duckdb.DuckDBPyConnection,
    run_dir: Path,
    tile_size_bp: int,
) -> None:
    source = run_dir / "annotation/variant_annotations.tsv.gz"
    if not source.is_file():
        raise ReleaseBuildError(f"Source annotation table not found: {source}")
    pattern = _sql_literal(VARIANT_KEY_PATTERN)
    connection.execute(
        f"""
        CREATE TABLE source_contexts AS
        WITH parsed AS (
            SELECT
                variant_key,
                gene_id,
                event_type,
                regexp_extract(variant_key, {pattern}, 1) AS chromosome,
                try_cast(
                    regexp_extract(variant_key, {pattern}, 2) AS BIGINT
                ) AS position1,
                regexp_extract(variant_key, {pattern}, 3) AS key_ref,
                regexp_extract(variant_key, {pattern}, 4) AS key_alt
            FROM read_csv(
                {_sql_literal(source)},
                delim = '\t',
                header = true,
                all_varchar = true
            )
        )
        SELECT
            variant_key,
            gene_id,
            event_type,
            key_ref AS ref,
            key_alt AS alt,
            chromosome,
            position1,
            cast(floor((position1 - 1) / {tile_size_bp}) AS BIGINT) AS tile_id
        FROM parsed
        """
    )


def _verify_source_contexts(
    connection: duckdb.DuckDBPyConnection,
    *,
    expected_context_count: int,
) -> None:
    row_count, invalid_count, unique_count = connection.execute(
        """
        SELECT
            count(*),
            count(*) FILTER (
                WHERE variant_key IS NULL
                   OR gene_id IS NULL
                   OR event_type IS NULL
                   OR chromosome = ''
                   OR position1 IS NULL
                   OR position1 < 1
                   OR ref = ''
                   OR alt = ''
                   OR tile_id IS NULL
            ),
            count(DISTINCT (variant_key, gene_id))
        FROM source_contexts
        """
    ).fetchone()
    if row_count != expected_context_count:
        raise ReleaseBuildError(
            "Source annotation row count does not match its manifest: "
            f"{row_count} != {expected_context_count}"
        )
    if invalid_count:
        raise ReleaseBuildError(
            f"Source annotation contains {invalid_count} invalid variant contexts"
        )
    if unique_count != row_count:
        raise ReleaseBuildError(
            "Source annotation contains duplicate (variant_key, gene_id) contexts"
        )


def _write_genes(
    connection: duckdb.DuckDBPyConnection,
    run_dir: Path,
    partial_dir: Path,
    config: BuildConfig,
) -> None:
    source = run_dir / "fetch/genes.tsv.gz"
    target = partial_dir / "genes.parquet"
    connection.execute(
        f"""
        COPY (
            SELECT
                gene_id,
                symbol,
                description,
                gene_type,
                chromosome,
                genomic_accession,
                try_cast("begin" AS BIGINT) AS start1,
                try_cast("end" AS BIGINT) AS end1,
                orientation,
                try_cast(sequence_length AS BIGINT) AS sequence_length,
                ensembl_gene_ids
            FROM read_csv(
                {_sql_literal(source)},
                delim = '\t',
                header = true,
                all_varchar = true
            )
            ORDER BY try_cast(gene_id AS UBIGINT), gene_id
        ) TO {_sql_literal(target)} (
            FORMAT parquet,
            COMPRESSION zstd,
            COMPRESSION_LEVEL 3,
            ROW_GROUP_SIZE {config.row_group_size}
        )
        """
    )


def _write_partitioned_tables(
    connection: duckdb.DuckDBPyConnection,
    partial_dir: Path,
    config: BuildConfig,
) -> None:
    variants_dir = partial_dir / "variants"
    gene_variants_dir = partial_dir / "gene_variants"
    options = f"""
        FORMAT parquet,
        COMPRESSION zstd,
        COMPRESSION_LEVEL 3,
        ROW_GROUP_SIZE {config.row_group_size},
        PARTITION_BY (chromosome, tile_id),
        WRITE_PARTITION_COLUMNS true
    """
    connection.execute(
        f"""
        COPY (
            SELECT DISTINCT
                variant_key,
                chromosome,
                position1,
                ref,
                alt,
                event_type,
                tile_id
            FROM source_contexts
            ORDER BY chromosome, tile_id, position1, ref, alt, event_type
        ) TO {_sql_literal(variants_dir)} ({options})
        """
    )
    connection.execute(
        f"""
        COPY (
            SELECT
                variant_key,
                gene_id,
                chromosome,
                tile_id
            FROM source_contexts
            ORDER BY chromosome, tile_id, gene_id, variant_key
        ) TO {_sql_literal(gene_variants_dir)} ({options})
        """
    )


def _verify_release_tables(
    connection: duckdb.DuckDBPyConnection,
    partial_dir: Path,
    *,
    expected_gene_count: int,
    expected_context_count: int,
    tile_size_bp: int,
) -> list[dict[str, Any]]:
    genes = _parquet_relation(partial_dir / "genes.parquet")
    variants = _parquet_relation(partial_dir / "variants")
    gene_variants = _parquet_relation(partial_dir / "gene_variants")

    _require_schema(connection, genes, GENE_COLUMNS, "genes")
    _require_schema(connection, variants, VARIANT_COLUMNS, "variants")
    _require_schema(
        connection,
        gene_variants,
        GENE_VARIANT_COLUMNS,
        "gene_variants",
    )

    gene_count, unique_genes, invalid_genes = connection.execute(
        f"""
        SELECT
            count(*),
            count(DISTINCT gene_id),
            count(*) FILTER (
                WHERE gene_id IS NULL
                   OR chromosome IS NULL
                   OR start1 IS NULL
                   OR end1 IS NULL
                   OR start1 < 1
                   OR end1 < start1
                   OR sequence_length IS NULL
                   OR sequence_length < 1
            )
        FROM {genes}
        """
    ).fetchone()
    if gene_count != expected_gene_count or unique_genes != gene_count:
        raise ReleaseBuildError(
            "Gene release count or uniqueness check failed: "
            f"rows={gene_count}, unique={unique_genes}, expected={expected_gene_count}"
        )
    if invalid_genes:
        raise ReleaseBuildError(f"Gene release contains {invalid_genes} invalid rows")

    variant_count, unique_variants, invalid_variants = connection.execute(
        f"""
        SELECT
            count(*),
            count(DISTINCT variant_key),
            count(*) FILTER (
                WHERE variant_key IS NULL
                   OR chromosome IS NULL
                   OR position1 IS NULL
                   OR position1 < 1
                   OR ref IS NULL
                   OR alt IS NULL
                   OR tile_id <> cast(floor((position1 - 1) / {tile_size_bp}) AS BIGINT)
            )
        FROM {variants}
        """
    ).fetchone()
    if unique_variants != variant_count:
        raise ReleaseBuildError("Variant release primary key is not unique")
    if invalid_variants:
        raise ReleaseBuildError(
            f"Variant release contains {invalid_variants} invalid rows"
        )

    context_count, unique_contexts = connection.execute(
        f"""
        SELECT count(*), count(DISTINCT (variant_key, gene_id))
        FROM {gene_variants}
        """
    ).fetchone()
    if context_count != expected_context_count or unique_contexts != context_count:
        raise ReleaseBuildError(
            "Gene-variant release count or uniqueness check failed: "
            f"rows={context_count}, unique={unique_contexts}, "
            f"expected={expected_context_count}"
        )

    missing_variants = connection.execute(
        f"""
        SELECT count(*)
        FROM {gene_variants} AS contexts
        ANTI JOIN {variants} AS alleles USING (variant_key)
        """
    ).fetchone()[0]
    missing_genes = connection.execute(
        f"""
        SELECT count(*)
        FROM {gene_variants} AS contexts
        ANTI JOIN {genes} AS gene USING (gene_id)
        """
    ).fetchone()[0]
    if missing_variants or missing_genes:
        raise ReleaseBuildError(
            "Gene-variant foreign keys are incomplete: "
            f"missing_variants={missing_variants}, missing_genes={missing_genes}"
        )

    return [
        _table_manifest(
            partial_dir,
            name="genes",
            relative_path="genes.parquet",
            row_count=gene_count,
            columns=GENE_COLUMNS,
            primary_key=("gene_id",),
            partitioning=(),
        ),
        _table_manifest(
            partial_dir,
            name="variants",
            relative_path="variants",
            row_count=variant_count,
            columns=VARIANT_COLUMNS,
            primary_key=("variant_key",),
            partitioning=("chromosome", "tile_id"),
        ),
        _table_manifest(
            partial_dir,
            name="gene_variants",
            relative_path="gene_variants",
            row_count=context_count,
            columns=GENE_VARIANT_COLUMNS,
            primary_key=("variant_key", "gene_id"),
            partitioning=("chromosome", "tile_id"),
        ),
    ]


def _require_schema(
    connection: duckdb.DuckDBPyConnection,
    relation: str,
    expected: tuple[tuple[str, str], ...],
    name: str,
) -> None:
    observed = tuple(
        (row[0], row[1])
        for row in connection.execute(f"DESCRIBE SELECT * FROM {relation}").fetchall()
    )
    if observed != expected:
        raise ReleaseBuildError(
            f"Unexpected {name} schema: observed {observed}, expected {expected}"
        )


def _parquet_relation(path: Path) -> str:
    files = [path] if path.is_file() else sorted(path.rglob("*.parquet"))
    if not files:
        raise ReleaseBuildError(f"Parquet table contains no files: {path}")
    paths = ", ".join(_sql_literal(file) for file in files)
    return f"read_parquet([{paths}], hive_partitioning = false)"


def _table_manifest(
    release_dir: Path,
    *,
    name: str,
    relative_path: str,
    row_count: int,
    columns: tuple[tuple[str, str], ...],
    primary_key: tuple[str, ...],
    partitioning: tuple[str, ...],
) -> dict[str, Any]:
    path = release_dir / relative_path
    files = [path] if path.is_file() else sorted(path.rglob("*.parquet"))
    return {
        "name": name,
        "relative_path": relative_path,
        "row_count": row_count,
        "file_count": len(files),
        "size_bytes": sum(file.stat().st_size for file in files),
        "sha256": _dataset_sha256(path, files),
        "columns": [
            {"name": column_name, "type": column_type}
            for column_name, column_type in columns
        ],
        "primary_key": list(primary_key),
        "partitioning": list(partitioning),
    }


def _dataset_sha256(root: Path, files: list[Path]) -> str:
    digest = hashlib.sha256()
    base = root.parent if root.is_file() else root
    for file in files:
        relative = file.relative_to(base).as_posix()
        digest.update(relative.encode("utf-8"))
        digest.update(b"\0")
        with file.open("rb") as handle:
            for chunk in iter(lambda: handle.read(1024 * 1024), b""):
                digest.update(chunk)
    return digest.hexdigest()


def _write_json_atomic(path: Path, payload: dict[str, Any]) -> None:
    descriptor, temporary_name = tempfile.mkstemp(
        dir=path.parent,
        prefix=f".{path.name}.",
        suffix=".tmp",
        text=True,
    )
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, indent=2, sort_keys=True)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def _sql_literal(value: Path | str) -> str:
    return "'" + str(value).replace("'", "''") + "'"
