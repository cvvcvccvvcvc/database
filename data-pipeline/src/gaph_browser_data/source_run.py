"""Validate and inspect immutable GAPH source runs without scanning data rows."""

from __future__ import annotations

import gzip
import hashlib
import json
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import duckdb

from .errors import RunValidationError


@dataclass(frozen=True)
class TableSpec:
    name: str
    relative_path: str
    required_columns: tuple[str, ...]
    required: bool = True


REQUIRED_TABLES = (
    TableSpec(
        "genes",
        "fetch/genes.tsv.gz",
        (
            "gene_id",
            "symbol",
            "description",
            "gene_type",
            "assembly_accession",
            "genomic_accession",
            "chromosome",
            "begin",
            "end",
            "orientation",
            "sequence_length",
            "ensembl_gene_ids",
        ),
    ),
    TableSpec(
        "target_features",
        "fetch/target_features.tsv.gz",
        ("gene_id", "feature_type", "target_start0", "target_end0"),
    ),
    TableSpec(
        "fetch_failures",
        "fetch/failures.tsv.gz",
        ("gene_id", "failure_type", "message"),
    ),
    TableSpec(
        "strategy_summary",
        "alignment/strategy_summary.tsv.gz",
        (
            "strategy",
            "gene_count",
            "summary_row_count",
            "aligned_summary_row_count",
            "event_count",
        ),
    ),
    TableSpec(
        "feature_coverage",
        "alignment/feature_coverage.tsv.gz",
        ("gene_id", "strategy", "feature_type"),
    ),
    TableSpec(
        "alignment_failures",
        "alignment/failures.tsv.gz",
        (
            "gene_id",
            "ortholog_gene_id",
            "strategy",
            "tool",
            "failure_type",
            "message",
        ),
    ),
    TableSpec(
        "variant_annotations",
        "annotation/variant_annotations.tsv.gz",
        (
            "variant_key",
            "gene_id",
            "event_type",
            "ref",
            "alt",
            "lookup_status",
            "strategies",
            "support_row_count",
            "support_ortholog_count",
            "clinvar_id",
            "clinvar_sig",
            "clinvar_revstat",
            "clinvar_review_stars",
            "clinvar_review_stars_status",
            "clinvar_allele_id",
            "clinvar_scv_count",
            "clinvar_hgvs",
            "clinvar_disease",
            "clinvar_variant_type",
            "gnomad_af",
            "gnomad_af_source",
            "gnomad_csq",
        ),
    ),
    TableSpec(
        "variant_strategy_support",
        "annotation/variant_strategy_support.tsv.gz",
        (
            "variant_key",
            "gene_id",
            "strategy",
            "alt_support_row_count",
            "alt_support_ortholog_count",
            "site_aligned_ortholog_count",
        ),
    ),
    TableSpec(
        "annotation_failures",
        "annotation/failures.tsv.gz",
        ("source", "scope", "chrom", "start", "end", "failure_type", "message"),
    ),
)

OPTIONAL_TABLES = (
    TableSpec(
        "taxonomy_summary",
        "alignment/taxonomy_summary.tsv.gz",
        (
            "taxonomic_scope",
            "evidence_unit",
            "gene_count",
            "ortholog_count",
            "taxon_count",
            "unit_count",
            "orthologs_per_gene_median",
            "units_per_gene_median",
        ),
        required=False,
    ),
    TableSpec(
        "ortholog_evidence_summary",
        "annotation/ortholog_evidence_summary.tsv.gz",
        (
            "strategy",
            "target_context",
            "taxonomic_scope",
            "evidence_unit",
            "site_aligned_count",
            "alt_support_count",
            "gnomad_found_count",
            "gnomad_not_found_count",
            "gnomad_lookup_failed_count",
        ),
        required=False,
    ),
)

VEP_TABLE = TableSpec(
    "vep_variant_annotations",
    "analytics/vep_consequences/variant_annotations.vep.tsv.gz",
    REQUIRED_TABLES[6].required_columns
    + ("vep_status", "vep_primary_consequence", "vep_consequence_terms"),
    required=False,
)
VEP_MANIFEST_PATH = "analytics/vep_consequences/manifest.json"
ORTHOLOG_SUPPORT_PATH = "annotation/variant_ortholog_support"
ORTHOLOG_SUPPORT_COLUMNS = (
    "variant_key",
    "gene_id",
    "strategy",
    "ortholog_gene_id",
    "tax_id",
    "taxname",
    "support_row_count",
)
TARGET_ASSEMBLY_ACCESSION = "GCF_000001405.40"
STAGE_MANIFESTS = (
    "fetch/manifest.json",
    "alignment/manifest.json",
    "annotation/manifest.json",
)


def validate_source_run(run_dir: Path | str) -> None:
    """Raise a concrete error unless *run_dir* is a completed compatible run."""

    inspect_source_run(run_dir)


def inspect_source_run(run_dir: Path | str) -> dict[str, Any]:
    """Validate a source run and return a portable, bounded-cost inventory."""

    root = Path(run_dir).expanduser()
    if not root.is_dir():
        raise RunValidationError(f"Source run directory not found: {root}")

    run_manifest_path = root / "run_manifest.json"
    run_manifest = _read_json_object(run_manifest_path)
    _validate_root_manifest(run_manifest, run_manifest_path)

    fetch_manifest = _read_json_object(root / STAGE_MANIFESTS[0])
    alignment_manifest = _read_json_object(root / STAGE_MANIFESTS[1])
    annotation_manifest = _read_json_object(root / STAGE_MANIFESTS[2])
    if fetch_manifest.get("target_assembly_accession") != TARGET_ASSEMBLY_ACCESSION:
        raise RunValidationError(
            "Unsupported target assembly: expected "
            f"{TARGET_ASSEMBLY_ACCESSION}, observed "
            f"{fetch_manifest.get('target_assembly_accession')!r}"
        )

    tables = [_inspect_table(root, spec) for spec in REQUIRED_TABLES]
    optional_names: set[str] = set()
    for spec in OPTIONAL_TABLES:
        if (root / spec.relative_path).is_file():
            tables.append(_inspect_table(root, spec))
            optional_names.add(spec.name)

    vep_manifest_path = root / VEP_MANIFEST_PATH
    vep_table_path = root / VEP_TABLE.relative_path
    if vep_manifest_path.is_file() != vep_table_path.is_file():
        raise RunValidationError(
            "Bulk VEP output is incomplete: manifest and annotation table "
            "must both exist"
        )
    vep_manifest: dict[str, Any] | None = None
    if vep_manifest_path.is_file():
        vep_manifest = _read_json_object(vep_manifest_path)
        _validate_vep_manifest(
            vep_manifest,
            vep_manifest_path,
            root,
            expected_rows=_optional_int(annotation_manifest, "variant_context_count"),
        )
        tables.append(_inspect_table(root, VEP_TABLE))

    exact_support = _inspect_ortholog_support(root, annotation_manifest)
    if exact_support is not None:
        tables.append(exact_support)

    strategies = _string_list(
        alignment_manifest.get("strategies"),
        root / STAGE_MANIFESTS[1],
        "strategies",
    )
    strategy_count = _optional_int(alignment_manifest, "strategy_count")
    if strategy_count is not None and strategy_count != len(strategies):
        raise RunValidationError(
            "Alignment strategy_count does not match strategies: "
            f"{strategy_count} != {len(strategies)}"
        )
    counts = {
        "input_gene_count": _optional_int(fetch_manifest, "input_record_count"),
        "target_gene_count": _optional_int(fetch_manifest, "target_gene_count"),
        "alignment_gene_count": _optional_int(alignment_manifest, "gene_count"),
        "alignment_task_count": _optional_int(
            alignment_manifest, "alignment_task_count"
        ),
        "variant_context_count": _optional_int(
            annotation_manifest, "variant_context_count"
        ),
        "event_row_count": _optional_int(annotation_manifest, "event_row_count"),
        "strategy_evidence_count": _optional_int(
            annotation_manifest, "variant_strategy_support_count"
        ),
        "variant_ortholog_support_count": _optional_int(
            annotation_manifest, "variant_ortholog_support_count"
        ),
    }
    quality = {
        "fetch_failure_count": _optional_int(fetch_manifest, "failure_count"),
        "alignment_failure_count": _optional_int(
            alignment_manifest, "failure_count"
        ),
        "annotation_failure_count": _optional_int(
            annotation_manifest, "failure_count"
        ),
        "gnomad_region_failure_count": _optional_int(
            annotation_manifest, "gnomad_region_failure_count"
        ),
    }

    return {
        "schema_version": 1,
        "run_id": root.name,
        "pipeline": "gaph_v2",
        "completion": {
            "stage": run_manifest["stage"],
            "status": run_manifest["status"],
            "success": run_manifest["success"],
            "exit_status": run_manifest["exit_status"],
            "completed_at": run_manifest.get("completed_at"),
        },
        "provenance": {
            "run_manifest_sha256": _sha256(run_manifest_path),
            "git_commit": run_manifest.get("git_commit"),
            "git_dirty": run_manifest.get("git_dirty"),
        },
        "counts": counts,
        "quality": quality,
        "strategies": strategies,
        "sources": _source_versions(fetch_manifest, annotation_manifest, vep_manifest),
        "capabilities": {
            "bulk_vep": vep_manifest is not None,
            "ortholog_evidence_summary": "ortholog_evidence_summary" in optional_names,
            "taxonomy_summary": "taxonomy_summary" in optional_names,
            "exact_taxon_support": exact_support is not None,
        },
        "tables": tables,
        "warnings": _quality_warnings(quality),
    }


def _inspect_ortholog_support(
    run_dir: Path,
    annotation_manifest: dict[str, Any],
) -> dict[str, Any] | None:
    support_dir = run_dir / ORTHOLOG_SUPPORT_PATH
    declared_fields = (
        "variant_ortholog_support_count",
        "variant_ortholog_support_file_count",
        "variant_ortholog_support_format",
        "variant_ortholog_support_path",
    )
    declared = any(annotation_manifest.get(field) is not None for field in declared_fields)
    if not support_dir.exists() and not declared:
        return None
    if not support_dir.is_dir():
        raise RunValidationError(
            f"Ortholog support dataset directory not found: {support_dir}"
        )
    if annotation_manifest.get("variant_ortholog_support_format") != "parquet_dataset":
        raise RunValidationError(
            "Ortholog support manifest format must be 'parquet_dataset'"
        )
    recorded_path = annotation_manifest.get("variant_ortholog_support_path")
    if recorded_path != "variant_ortholog_support":
        raise RunValidationError(
            "Ortholog support manifest path must be 'variant_ortholog_support'"
        )
    expected_files = _optional_int(
        annotation_manifest, "variant_ortholog_support_file_count"
    )
    expected_rows = _optional_int(
        annotation_manifest, "variant_ortholog_support_count"
    )
    if expected_files is None or expected_files < 1 or expected_rows is None:
        raise RunValidationError(
            "Ortholog support manifest must declare non-empty file and row counts"
        )
    files = sorted(support_dir.rglob("*.parquet"))
    if len(files) != expected_files:
        raise RunValidationError(
            "Ortholog support file count does not match its manifest: "
            f"{len(files)} != {expected_files}"
        )

    connection = duckdb.connect()
    try:
        relation = connection.read_parquet([str(path) for path in files])
        columns = list(relation.columns)
        row_count = int(relation.aggregate("count(*)").fetchone()[0])
    except duckdb.Error as error:
        raise RunValidationError(
            f"Cannot inspect ortholog support Parquet dataset: {error}"
        ) from error
    finally:
        connection.close()
    if columns != list(ORTHOLOG_SUPPORT_COLUMNS):
        raise RunValidationError(
            "Ortholog support dataset has an unexpected schema: "
            f"{columns}"
        )
    if row_count != expected_rows:
        raise RunValidationError(
            "Ortholog support row count does not match its manifest: "
            f"{row_count} != {expected_rows}"
        )
    return {
        "name": "variant_ortholog_support",
        "relative_path": ORTHOLOG_SUPPORT_PATH,
        "required": False,
        "size_bytes": sum(path.stat().st_size for path in files),
        "file_count": len(files),
        "row_count": row_count,
        "columns": columns,
    }


def _validate_root_manifest(manifest: dict[str, Any], path: Path) -> None:
    expected = {
        "schema_version": 1,
        "pipeline": "gaph_v2",
        "stage": "all",
        "status": "complete",
        "success": True,
        "exit_status": 0,
    }
    for key, value in expected.items():
        if manifest.get(key) != value:
            raise RunValidationError(
                f"Invalid {path.name}: expected {key}={value!r}, "
                f"observed {manifest.get(key)!r}"
            )
    completed_at = manifest.get("completed_at")
    if not isinstance(completed_at, str) or not completed_at:
        raise RunValidationError(f"Completed run has no completion timestamp: {path}")


def _validate_vep_manifest(
    manifest: dict[str, Any],
    manifest_path: Path,
    run_dir: Path,
    *,
    expected_rows: int | None,
) -> None:
    if manifest.get("status") != "complete":
        raise RunValidationError(
            f"Bulk VEP manifest is not complete: {manifest_path}"
        )
    output = manifest.get("output")
    if not isinstance(output, dict):
        raise RunValidationError(
            f"Bulk VEP manifest has no output identity: {manifest_path}"
        )
    _require_recorded_size(
        run_dir / VEP_TABLE.relative_path,
        output,
        "Bulk VEP output",
    )

    source = manifest.get("source")
    if not isinstance(source, dict):
        raise RunValidationError(
            f"Bulk VEP manifest has no source identity: {manifest_path}"
        )
    _require_recorded_size(
        run_dir / "annotation/variant_annotations.tsv.gz",
        source,
        "Bulk VEP source",
    )
    row_count = _optional_int(manifest, "row_count")
    if row_count is None:
        raise RunValidationError(f"Bulk VEP manifest has no row_count: {manifest_path}")
    if expected_rows is not None and row_count != expected_rows:
        raise RunValidationError(
            "Bulk VEP row count does not match annotation manifest: "
            f"{row_count} != {expected_rows}"
        )


def _require_recorded_size(path: Path, identity: dict[str, Any], label: str) -> None:
    size = identity.get("size_bytes")
    if isinstance(size, bool) or not isinstance(size, int):
        raise RunValidationError(f"{label} has no valid size_bytes in its manifest")
    actual = path.stat().st_size
    if size != actual:
        raise RunValidationError(
            f"{label} size changed: expected {size} bytes, observed {actual}: {path}"
        )


def _inspect_table(run_dir: Path, spec: TableSpec) -> dict[str, Any]:
    path = run_dir / spec.relative_path
    if not path.is_file():
        raise RunValidationError(f"Required source table not found: {path}")
    columns = _read_tsv_header(path)
    missing = [column for column in spec.required_columns if column not in columns]
    if missing:
        raise RunValidationError(
            f"Source table {spec.relative_path} is missing columns: "
            f"{', '.join(missing)}"
        )
    return {
        "name": spec.name,
        "relative_path": spec.relative_path,
        "required": spec.required,
        "size_bytes": path.stat().st_size,
        "columns": columns,
    }


def _read_tsv_header(path: Path) -> list[str]:
    try:
        opener = gzip.open if path.suffix == ".gz" else open
        with opener(path, "rt", encoding="utf-8", newline="") as handle:
            line = handle.readline()
    except (OSError, UnicodeError) as error:
        raise RunValidationError(
            f"Cannot read source table header {path}: {error}"
        ) from error
    columns = line.rstrip("\r\n").split("\t") if line else []
    if not columns or any(not column for column in columns):
        raise RunValidationError(f"Source table has an invalid or empty header: {path}")
    if len(columns) != len(set(columns)):
        raise RunValidationError(f"Source table has duplicate columns: {path}")
    return columns


def _read_json_object(path: Path) -> dict[str, Any]:
    if not path.is_file():
        raise RunValidationError(f"Required manifest not found: {path}")
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeError, json.JSONDecodeError) as error:
        raise RunValidationError(
            f"Cannot read JSON manifest {path}: {error}"
        ) from error
    if not isinstance(value, dict):
        raise RunValidationError(f"JSON manifest must contain an object: {path}")
    return value


def _optional_int(manifest: dict[str, Any], key: str) -> int | None:
    value = manifest.get(key)
    if value is None:
        return None
    if isinstance(value, bool) or not isinstance(value, int) or value < 0:
        raise RunValidationError(f"Manifest field {key} must be a non-negative integer")
    return value


def _string_list(value: Any, path: Path, key: str) -> list[str]:
    if (
        not isinstance(value, list)
        or not value
        or any(not isinstance(item, str) or not item for item in value)
        or len(value) != len(set(value))
    ):
        raise RunValidationError(
            f"Manifest field {key} must be a unique non-empty list: {path}"
        )
    return list(value)


def _source_versions(
    fetch_manifest: dict[str, Any],
    annotation_manifest: dict[str, Any],
    vep_manifest: dict[str, Any] | None,
) -> dict[str, Any]:
    vep_config = vep_manifest.get("config", {}) if vep_manifest else {}
    if not isinstance(vep_config, dict):
        vep_config = {}
    datasets_versions = fetch_manifest.get("datasets_versions", [])
    if not isinstance(datasets_versions, list):
        datasets_versions = []
    return {
        "target_assembly": {
            "accession": fetch_manifest.get("target_assembly_accession"),
            "name": fetch_manifest.get("target_assembly_name"),
        },
        "ncbi_datasets_versions": [
            value for value in datasets_versions if isinstance(value, str)
        ],
        "gnomad": {
            "dataset": annotation_manifest.get("gnomad_dataset"),
            "api_url": annotation_manifest.get("gnomad_api_url"),
        },
        "clinvar": _portable_file_identity(annotation_manifest.get("clinvar_vcf")),
        "vep": {
            "release": vep_config.get("release"),
            "backend": vep_config.get("backend"),
        },
    }


def _portable_file_identity(value: Any) -> dict[str, Any] | None:
    if not isinstance(value, dict):
        return None
    raw_path = value.get("path")
    return {
        "filename": Path(raw_path).name if isinstance(raw_path, str) else None,
        "size_bytes": value.get("size_bytes"),
        "mtime": value.get("mtime"),
    }


def _quality_warnings(quality: dict[str, int | None]) -> list[dict[str, str]]:
    warnings = []
    labels = {
        "fetch_failure_count": "Fetch manifest reports failed genes",
        "alignment_failure_count": "Alignment manifest reports failed strategy results",
        "annotation_failure_count": "Annotation manifest reports failures",
        "gnomad_region_failure_count": "gnomAD regions were not annotated",
    }
    for key, message in labels.items():
        count = quality[key]
        if count:
            warnings.append({"code": key, "message": f"{message}: {count}"})
    return warnings


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()
