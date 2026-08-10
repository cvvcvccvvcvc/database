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
VARIANT_KEY_PATTERN = r"^([^:]+):([0-9]+):([^>]*)>(.*)$"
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
ANNOTATION_COLUMNS = (
    ("variant_key", "VARCHAR"),
    ("gene_id", "VARCHAR"),
    ("lookup_status", "VARCHAR"),
    ("support_row_count", "BIGINT"),
    ("support_ortholog_count", "BIGINT"),
    ("clinvar_sig", "VARCHAR"),
    ("clinvar_revstat", "VARCHAR"),
    ("clinvar_review_stars", "BIGINT"),
    ("clinvar_review_stars_status", "VARCHAR"),
    ("clinvar_id", "VARCHAR"),
    ("clinvar_allele_id", "VARCHAR"),
    ("clinvar_scv_count", "BIGINT"),
    ("clinvar_hgvs", "VARCHAR"),
    ("clinvar_disease", "VARCHAR"),
    ("clinvar_variant_type", "VARCHAR"),
    ("gnomad_af", "DOUBLE"),
    ("gnomad_af_source", "VARCHAR"),
    ("gnomad_csq", "VARCHAR"),
    ("chromosome", "VARCHAR"),
    ("tile_id", "BIGINT"),
)
STRATEGY_EVIDENCE_COLUMNS = (
    ("variant_key", "VARCHAR"),
    ("gene_id", "VARCHAR"),
    ("strategy", "VARCHAR"),
    ("alt_support_row_count", "BIGINT"),
    ("alt_support_ortholog_count", "BIGINT"),
    ("site_aligned_ortholog_count", "BIGINT"),
    ("chromosome", "VARCHAR"),
    ("tile_id", "BIGINT"),
)
ORTHOLOG_SUPPORT_COLUMNS = (
    ("variant_key", "VARCHAR"),
    ("gene_id", "VARCHAR"),
    ("strategy", "VARCHAR"),
    ("ortholog_gene_id", "VARCHAR"),
    ("tax_id", "VARCHAR"),
    ("taxname", "VARCHAR"),
    ("support_row_count", "BIGINT"),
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
    has_exact_support = source["capabilities"]["exact_taxon_support"] is True
    try:
        _configure_connection(connection, config, spill_dir)
        _load_source_contexts(connection, run_dir, config.tile_size_bp)
        _load_strategy_evidence(connection, run_dir)
        if has_exact_support:
            _load_ortholog_support(connection, run_dir)
        _verify_source_contexts(
            connection,
            expected_context_count=expected_context_count,
        )
        _write_genes(connection, run_dir, partial_dir, config)
        _write_partitioned_tables(
            connection,
            partial_dir,
            config,
            has_exact_support=has_exact_support,
        )
        table_manifests = _verify_release_tables(
            connection,
            partial_dir,
            expected_gene_count=expected_gene_count,
            expected_context_count=expected_context_count,
            expected_strategy_evidence_count=source["counts"][
                "strategy_evidence_count"
            ],
            expected_ortholog_support_count=source["counts"][
                "variant_ortholog_support_count"
            ],
            tile_size_bp=config.tile_size_bp,
            has_exact_support=has_exact_support,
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
            "strategy_evidence": True,
            "annotations": True,
            "exact_taxon_support": has_exact_support,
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
    connection.execute("SET preserve_insertion_order = false")
    connection.execute("SET enable_progress_bar = false")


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
                lookup_status,
                try_cast(support_row_count AS BIGINT) AS support_row_count,
                try_cast(support_ortholog_count AS BIGINT) AS support_ortholog_count,
                nullif(clinvar_sig, '') AS clinvar_sig,
                nullif(clinvar_revstat, '') AS clinvar_revstat,
                try_cast(clinvar_review_stars AS BIGINT) AS clinvar_review_stars,
                nullif(clinvar_review_stars_status, '') AS clinvar_review_stars_status,
                nullif(clinvar_id, '') AS clinvar_id,
                nullif(clinvar_allele_id, '') AS clinvar_allele_id,
                try_cast(clinvar_scv_count AS BIGINT) AS clinvar_scv_count,
                nullif(clinvar_hgvs, '') AS clinvar_hgvs,
                nullif(clinvar_disease, '') AS clinvar_disease,
                nullif(clinvar_variant_type, '') AS clinvar_variant_type,
                try_cast(gnomad_af AS DOUBLE) AS gnomad_af,
                nullif(gnomad_af_source, '') AS gnomad_af_source,
                nullif(gnomad_csq, '') AS gnomad_csq,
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
            lookup_status,
            support_row_count,
            support_ortholog_count,
            clinvar_sig,
            clinvar_revstat,
            clinvar_review_stars,
            clinvar_review_stars_status,
            clinvar_id,
            clinvar_allele_id,
            clinvar_scv_count,
            clinvar_hgvs,
            clinvar_disease,
            clinvar_variant_type,
            gnomad_af,
            gnomad_af_source,
            gnomad_csq,
            key_ref AS ref,
            key_alt AS alt,
            chromosome,
            position1,
            cast(floor((position1 - 1) / {tile_size_bp}) AS BIGINT) AS tile_id
        FROM parsed
        """
    )


def _load_strategy_evidence(
    connection: duckdb.DuckDBPyConnection,
    run_dir: Path,
) -> None:
    source = run_dir / "annotation/variant_strategy_support.tsv.gz"
    if not source.is_file():
        raise ReleaseBuildError(f"Source strategy evidence table not found: {source}")
    connection.execute(
        f"""
        CREATE TABLE source_strategy_evidence AS
        SELECT
            evidence.variant_key,
            evidence.gene_id,
            evidence.strategy,
            try_cast(evidence.alt_support_row_count AS BIGINT)
                AS alt_support_row_count,
            try_cast(evidence.alt_support_ortholog_count AS BIGINT)
                AS alt_support_ortholog_count,
            try_cast(evidence.site_aligned_ortholog_count AS BIGINT)
                AS site_aligned_ortholog_count,
            context.chromosome,
            context.tile_id
        FROM read_csv(
            {_sql_literal(source)},
            delim = '\t',
            header = true,
            all_varchar = true
        ) AS evidence
        LEFT JOIN source_contexts AS context
          USING (variant_key, gene_id)
        """
    )


def _load_ortholog_support(
    connection: duckdb.DuckDBPyConnection,
    run_dir: Path,
) -> None:
    source = run_dir / "annotation/variant_ortholog_support"
    files = sorted(source.rglob("*.parquet")) if source.is_dir() else []
    if not files:
        raise ReleaseBuildError(f"Source ortholog support dataset not found: {source}")
    paths = ", ".join(_sql_literal(path) for path in files)
    connection.execute(
        f"""
        CREATE VIEW source_ortholog_support AS
        SELECT
            support.variant_key,
            support.gene_id,
            support.strategy,
            support.ortholog_gene_id,
            support.tax_id,
            support.taxname,
            try_cast(support.support_row_count AS BIGINT) AS support_row_count,
            context.chromosome,
            context.tile_id
        FROM read_parquet([{paths}], hive_partitioning = false) AS support
        LEFT JOIN source_contexts AS context
          USING (variant_key, gene_id)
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
                   OR (ref = '' AND alt = '')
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
    *,
    has_exact_support: bool,
) -> None:
    variants_dir = partial_dir / "variants"
    gene_variants_dir = partial_dir / "gene_variants"
    annotations_dir = partial_dir / "annotations"
    strategy_evidence_dir = partial_dir / "strategy_evidence"
    ortholog_support_dir = partial_dir / "ortholog_support"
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
    if has_exact_support:
        connection.execute(
            f"""
            COPY (
                SELECT *
                FROM source_ortholog_support
            ) TO {_sql_literal(ortholog_support_dir)} ({options})
            """
        )
    connection.execute(
        f"""
        COPY (
            SELECT
                variant_key,
                gene_id,
                lookup_status,
                support_row_count,
                support_ortholog_count,
                clinvar_sig,
                clinvar_revstat,
                clinvar_review_stars,
                clinvar_review_stars_status,
                clinvar_id,
                clinvar_allele_id,
                clinvar_scv_count,
                clinvar_hgvs,
                clinvar_disease,
                clinvar_variant_type,
                gnomad_af,
                gnomad_af_source,
                gnomad_csq,
                chromosome,
                tile_id
            FROM source_contexts
            ORDER BY chromosome, tile_id, gene_id, variant_key
        ) TO {_sql_literal(annotations_dir)} ({options})
        """
    )
    connection.execute(
        f"""
        COPY (
            SELECT *
            FROM source_strategy_evidence
            ORDER BY chromosome, tile_id, gene_id, variant_key, strategy
        ) TO {_sql_literal(strategy_evidence_dir)} ({options})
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
    expected_strategy_evidence_count: int | None,
    expected_ortholog_support_count: int | None,
    tile_size_bp: int,
    has_exact_support: bool,
) -> list[dict[str, Any]]:
    genes = _parquet_relation(partial_dir / "genes.parquet")
    variants = _parquet_relation(partial_dir / "variants")
    gene_variants = _parquet_relation(partial_dir / "gene_variants")
    annotations = _parquet_relation(partial_dir / "annotations")
    strategy_evidence = _parquet_relation(partial_dir / "strategy_evidence")
    ortholog_support = (
        _parquet_relation(partial_dir / "ortholog_support")
        if has_exact_support
        else None
    )

    _require_schema(connection, genes, GENE_COLUMNS, "genes")
    _require_schema(connection, variants, VARIANT_COLUMNS, "variants")
    _require_schema(
        connection,
        gene_variants,
        GENE_VARIANT_COLUMNS,
        "gene_variants",
    )
    if ortholog_support is not None:
        _require_schema(
            connection,
            ortholog_support,
            ORTHOLOG_SUPPORT_COLUMNS,
            "ortholog_support",
        )
    _require_schema(connection, annotations, ANNOTATION_COLUMNS, "annotations")
    _require_schema(
        connection,
        strategy_evidence,
        STRATEGY_EVIDENCE_COLUMNS,
        "strategy_evidence",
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

    annotation_count, unique_annotations, invalid_annotations = connection.execute(
        f"""
        SELECT
            count(*),
            count(DISTINCT (variant_key, gene_id)),
            count(*) FILTER (
                WHERE lookup_status IS NULL
                   OR support_row_count IS NULL
                   OR support_row_count < 0
                   OR support_ortholog_count IS NULL
                   OR support_ortholog_count < 0
                   OR (clinvar_review_stars IS NOT NULL AND clinvar_review_stars < 0)
                   OR (clinvar_scv_count IS NOT NULL AND clinvar_scv_count < 0)
                   OR (gnomad_af IS NOT NULL AND (gnomad_af < 0 OR gnomad_af > 1))
            )
        FROM {annotations}
        """
    ).fetchone()
    if annotation_count != context_count or unique_annotations != annotation_count:
        raise ReleaseBuildError(
            "Annotation release count or uniqueness check failed: "
            f"rows={annotation_count}, unique={unique_annotations}, "
            f"expected={context_count}"
        )
    if invalid_annotations:
        raise ReleaseBuildError(
            f"Annotation release contains {invalid_annotations} invalid rows"
        )

    evidence_count, unique_evidence, invalid_evidence = connection.execute(
        f"""
        SELECT
            count(*),
            count(DISTINCT (variant_key, gene_id, strategy)),
            count(*) FILTER (
                WHERE variant_key IS NULL
                   OR gene_id IS NULL
                   OR strategy IS NULL
                   OR strategy = ''
                   OR chromosome IS NULL
                   OR tile_id IS NULL
                   OR alt_support_row_count IS NULL
                   OR alt_support_row_count < 0
                   OR alt_support_ortholog_count IS NULL
                   OR alt_support_ortholog_count < 0
                   OR (
                       site_aligned_ortholog_count IS NOT NULL
                       AND site_aligned_ortholog_count < 0
                   )
            )
        FROM {strategy_evidence}
        """
    ).fetchone()
    if expected_strategy_evidence_count is None:
        raise ReleaseBuildError(
            "Source manifest does not contain strategy evidence row count"
        )
    if evidence_count != expected_strategy_evidence_count or unique_evidence != evidence_count:
        raise ReleaseBuildError(
            "Strategy evidence count or uniqueness check failed: "
            f"rows={evidence_count}, unique={unique_evidence}, "
            f"expected={expected_strategy_evidence_count}"
        )
    if invalid_evidence:
        raise ReleaseBuildError(
            f"Strategy evidence release contains {invalid_evidence} invalid rows"
        )

    orphan_annotations = connection.execute(
        f"""
        SELECT count(*)
        FROM {annotations} AS evidence
        ANTI JOIN {gene_variants} AS context USING (variant_key, gene_id)
        """
    ).fetchone()[0]
    orphan_strategy_evidence = connection.execute(
        f"""
        SELECT count(*)
        FROM {strategy_evidence} AS evidence
        ANTI JOIN {gene_variants} AS context USING (variant_key, gene_id)
        """
    ).fetchone()[0]
    if orphan_annotations or orphan_strategy_evidence:
        raise ReleaseBuildError(
            "Evidence tables contain orphan contexts: "
            f"annotations={orphan_annotations}, "
            f"strategy_evidence={orphan_strategy_evidence}"
        )

    ortholog_support_count = 0
    if ortholog_support is not None:
        if expected_ortholog_support_count is None:
            raise ReleaseBuildError(
                "Source manifest does not contain ortholog support row count"
            )
        ortholog_support_count, invalid_ortholog_support = connection.execute(
            f"""
            SELECT
                count(*),
                count(*) FILTER (
                    WHERE variant_key IS NULL
                       OR gene_id IS NULL
                       OR strategy IS NULL
                       OR strategy = ''
                       OR ortholog_gene_id IS NULL
                       OR ortholog_gene_id = ''
                       OR support_row_count IS NULL
                       OR support_row_count < 1
                       OR chromosome IS NULL
                       OR tile_id IS NULL
                )
            FROM {ortholog_support}
            """
        ).fetchone()
        if ortholog_support_count != expected_ortholog_support_count:
            raise ReleaseBuildError(
                "Ortholog support count does not match its source manifest: "
                f"{ortholog_support_count} != {expected_ortholog_support_count}"
            )
        if invalid_ortholog_support:
            raise ReleaseBuildError(
                "Ortholog support release contains "
                f"{invalid_ortholog_support} invalid rows"
            )
        inconsistent_support = connection.execute(
            f"""
            WITH exact AS (
                SELECT
                    variant_key,
                    gene_id,
                    strategy,
                    count(*) AS ortholog_count,
                    sum(support_row_count) AS row_count
                FROM {ortholog_support}
                GROUP BY variant_key, gene_id, strategy
            )
            SELECT count(*)
            FROM exact
            FULL OUTER JOIN {strategy_evidence} AS evidence
              USING (variant_key, gene_id, strategy)
            WHERE exact.variant_key IS NULL
               OR evidence.variant_key IS NULL
               OR exact.ortholog_count <> evidence.alt_support_ortholog_count
               OR exact.row_count <> evidence.alt_support_row_count
            """
        ).fetchone()[0]
        if inconsistent_support:
            raise ReleaseBuildError(
                "Ortholog support does not reconcile with strategy evidence: "
                f"{inconsistent_support} strategy rows differ"
            )

    tables = [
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
        _table_manifest(
            partial_dir,
            name="annotations",
            relative_path="annotations",
            row_count=annotation_count,
            columns=ANNOTATION_COLUMNS,
            primary_key=("variant_key", "gene_id"),
            partitioning=("chromosome", "tile_id"),
        ),
        _table_manifest(
            partial_dir,
            name="strategy_evidence",
            relative_path="strategy_evidence",
            row_count=evidence_count,
            columns=STRATEGY_EVIDENCE_COLUMNS,
            primary_key=("variant_key", "gene_id", "strategy"),
            partitioning=("chromosome", "tile_id"),
        ),
    ]
    if ortholog_support is not None:
        tables.append(
            _table_manifest(
                partial_dir,
                name="ortholog_support",
                relative_path="ortholog_support",
                row_count=ortholog_support_count,
                columns=ORTHOLOG_SUPPORT_COLUMNS,
                primary_key=(
                    "variant_key",
                    "gene_id",
                    "strategy",
                    "ortholog_gene_id",
                ),
                partitioning=("chromosome", "tile_id"),
            )
        )
    return tables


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
