"""Small synthetic completed-run fixture used by data-pipeline tests."""

from __future__ import annotations

import gzip
import json
from pathlib import Path

from gaph_browser_data.source_run import OPTIONAL_TABLES, REQUIRED_TABLES, VEP_TABLE


def create_source_run(
    parent: Path,
    *,
    include_optional: bool = True,
    include_vep: bool = True,
    gnomad_failures: int = 0,
) -> Path:
    run = parent / "synthetic_run"
    _write_json(
        run / "run_manifest.json",
        {
            "schema_version": 1,
            "pipeline": "gaph_v2",
            "stage": "all",
            "status": "complete",
            "success": True,
            "exit_status": 0,
            "completed_at": "2026-08-01T10:00:00Z",
            "git_commit": "a" * 40,
            "git_dirty": False,
        },
    )
    _write_json(
        run / "fetch/manifest.json",
        {
            "input_record_count": 2,
            "target_gene_count": 2,
            "failure_count": 0,
            "target_assembly_accession": "GCF_000001405.40",
            "target_assembly_name": "GRCh38.p14",
            "datasets_versions": ["datasets version: 18.33.1"],
        },
    )
    _write_json(
        run / "alignment/manifest.json",
        {
            "strategies": ["minimap2_asm20", "nucmer"],
            "strategy_count": 2,
            "gene_count": 2,
            "alignment_task_count": 2,
            "failure_count": 1,
        },
    )
    _write_json(
        run / "annotation/manifest.json",
        {
            "variant_context_count": 11,
            "event_row_count": 20,
            "variant_strategy_support_count": 17,
            "failure_count": 0,
            "gnomad_region_failure_count": gnomad_failures,
            "gnomad_dataset": "gnomad_r4",
            "gnomad_api_url": "https://gnomad.broadinstitute.org/api",
            "clinvar_vcf": {
                "path": "/cluster/reference/clinvar.vcf.gz",
                "size_bytes": 1234,
                "mtime": 1768137039,
            },
        },
    )

    for spec in REQUIRED_TABLES:
        _write_tsv(run / spec.relative_path, spec.required_columns)
    if include_optional:
        for spec in OPTIONAL_TABLES:
            _write_tsv(run / spec.relative_path, spec.required_columns)

    if include_vep:
        _write_tsv(run / VEP_TABLE.relative_path, VEP_TABLE.required_columns)
        source = run / "annotation/variant_annotations.tsv.gz"
        output = run / VEP_TABLE.relative_path
        _write_json(
            run / "analytics/vep_consequences/manifest.json",
            {
                "schema_version": 1,
                "status": "complete",
                "row_count": 11,
                "source": {
                    "path": "/obsolete/cluster/path/variant_annotations.tsv.gz",
                    "size_bytes": source.stat().st_size,
                },
                "output": {
                    "path": "/obsolete/cluster/path/variant_annotations.vep.tsv.gz",
                    "size_bytes": output.stat().st_size,
                },
                "config": {"backend": "local", "release": "116"},
            },
        )
    return run


def rewrite_table(path: Path, columns: tuple[str, ...] | list[str]) -> None:
    _write_tsv(path, columns)


def _write_json(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")


def _write_tsv(path: Path, columns: tuple[str, ...] | list[str]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(path, "wt", encoding="utf-8", newline="") as handle:
        handle.write("\t".join(columns) + "\n")
