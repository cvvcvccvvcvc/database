"""Small synthetic completed-run fixture used by data-pipeline tests."""

from __future__ import annotations

import csv
import gzip
import json
from pathlib import Path

import duckdb

from gaph_browser_data.source_run import OPTIONAL_TABLES, REQUIRED_TABLES, VEP_TABLE


def create_source_run(
    parent: Path,
    *,
    run_name: str = "synthetic_run",
    gene_id_offset: int = 0,
    include_optional: bool = True,
    include_vep: bool = True,
    include_exact_support: bool = True,
    gnomad_failures: int = 0,
    indel_variant_key: str = "2:200:>A",
    indel_event_type: str = "ins",
) -> Path:
    run = parent / run_name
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
            "variant_context_count": 3,
            "event_row_count": 3,
            "variant_strategy_support_count": 3,
            "variant_ortholog_support_count": 4 if include_exact_support else None,
            "variant_ortholog_support_file_count": 1 if include_exact_support else None,
            "variant_ortholog_support_format": (
                "parquet_dataset" if include_exact_support else None
            ),
            "variant_ortholog_support_path": (
                "variant_ortholog_support" if include_exact_support else None
            ),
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
    _write_tsv(
        run / "fetch/genes.tsv.gz",
        REQUIRED_TABLES[0].required_columns,
        [
            {
                "gene_id": "1",
                "symbol": "GENE1",
                "description": "Synthetic gene one",
                "gene_type": "PROTEIN_CODING",
                "assembly_accession": "GCF_000001405.40",
                "genomic_accession": "NC_000001.11",
                "chromosome": "1",
                "begin": "50",
                "end": "150",
                "orientation": "plus",
                "sequence_length": "101",
                "ensembl_gene_ids": "ENSG00000000001",
            },
            {
                "gene_id": "2",
                "symbol": "GENE2",
                "description": "Synthetic gene two",
                "gene_type": "PROTEIN_CODING",
                "assembly_accession": "GCF_000001405.40",
                "genomic_accession": "NC_000002.12",
                "chromosome": "2",
                "begin": "90",
                "end": "250",
                "orientation": "minus",
                "sequence_length": "161",
                "ensembl_gene_ids": "ENSG00000000002",
            },
        ],
    )
    annotation_rows = [
        {
            "variant_key": "1:100:A>G",
            "gene_id": "1",
            "event_type": "snv",
            "ref": "A",
            "alt": "G",
            "lookup_status": "ok",
            "strategies": "minimap2_asm20",
            "support_row_count": "2",
            "support_ortholog_count": "2",
            "clinvar_sig": "Pathogenic",
            "clinvar_review_stars": "2",
            "clinvar_id": "123",
            "clinvar_scv_count": "4",
            "clinvar_hgvs": "NC_000001.11:g.100A>G",
            "clinvar_disease": "Synthetic condition",
            "gnomad_af": "0.00025",
            "gnomad_af_source": "joint",
            "gnomad_csq": "missense_variant",
        },
        {
            "variant_key": "1:100:A>G",
            "gene_id": "2",
            "event_type": "snv",
            "ref": "A",
            "alt": "G",
            "lookup_status": "ok",
            "strategies": "minimap2_asm20",
            "support_row_count": "1",
            "support_ortholog_count": "1",
        },
        {
            "variant_key": indel_variant_key,
            "gene_id": "2",
            "event_type": indel_event_type,
            "ref": "",
            "alt": "A",
            "lookup_status": "ok",
            "strategies": "nucmer",
            "support_row_count": "1",
            "support_ortholog_count": "1",
        },
    ]
    if gene_id_offset:
        for row in annotation_rows:
            row["gene_id"] = str(int(row["gene_id"]) + gene_id_offset)
        gene_rows = []
        with gzip.open(run / "fetch/genes.tsv.gz", "rt", encoding="utf-8") as handle:
            gene_rows = list(csv.DictReader(handle, delimiter="\t"))
        for row in gene_rows:
            row["gene_id"] = str(int(row["gene_id"]) + gene_id_offset)
        _write_tsv(
            run / "fetch/genes.tsv.gz",
            REQUIRED_TABLES[0].required_columns,
            gene_rows,
        )
    _write_tsv(
        run / "annotation/variant_annotations.tsv.gz",
        REQUIRED_TABLES[6].required_columns,
        annotation_rows,
    )
    _write_tsv(
        run / "annotation/variant_strategy_support.tsv.gz",
        REQUIRED_TABLES[7].required_columns,
        [
            {
                "variant_key": row["variant_key"],
                "gene_id": row["gene_id"],
                "strategy": row["strategies"],
                "alt_support_row_count": row["support_row_count"],
                "alt_support_ortholog_count": row["support_ortholog_count"],
                "site_aligned_ortholog_count": "3",
            }
            for row in annotation_rows
        ],
    )
    if include_exact_support:
        _write_exact_support(run, annotation_rows)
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
                "row_count": 3,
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


def _write_exact_support(run: Path, annotation_rows: list[dict[str, str]]) -> None:
    output_dir = run / "annotation/variant_ortholog_support"
    output_dir.mkdir(parents=True, exist_ok=True)
    rows = []
    for row in annotation_rows:
        for index in range(int(row["support_ortholog_count"])):
            rows.append(
                (
                    row["variant_key"],
                    row["gene_id"],
                    row["strategies"],
                    f"{row['gene_id']}0{index + 1}",
                    str(10090 + index),
                    "Synthetic species" if index == 0 else "Second species",
                    (
                        1
                        if index
                        else int(row["support_row_count"])
                        - int(row["support_ortholog_count"])
                        + 1
                    ),
                )
            )
    connection = duckdb.connect()
    try:
        connection.execute(
            "CREATE TABLE support (variant_key VARCHAR, gene_id VARCHAR, "
            "strategy VARCHAR, ortholog_gene_id VARCHAR, tax_id VARCHAR, "
            "taxname VARCHAR, support_row_count UBIGINT)"
        )
        connection.executemany("INSERT INTO support VALUES (?, ?, ?, ?, ?, ?, ?)", rows)
        connection.execute(
            "COPY support TO ? (FORMAT parquet, COMPRESSION zstd)",
            [str(output_dir / "part-00000.parquet")],
        )
    finally:
        connection.close()


def rewrite_table(
    path: Path,
    columns: tuple[str, ...] | list[str],
    rows: list[dict[str, str]] | None = None,
) -> None:
    _write_tsv(path, columns, rows)


def _write_json(path: Path, value: object) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, indent=2) + "\n", encoding="utf-8")


def _write_tsv(
    path: Path,
    columns: tuple[str, ...] | list[str],
    rows: list[dict[str, str]] | None = None,
) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    with gzip.open(path, "wt", encoding="utf-8", newline="") as handle:
        handle.write("\t".join(columns) + "\n")
        for row in rows or []:
            handle.write("\t".join(row.get(column, "") for column in columns) + "\n")
