# Release Contract

## Source Run

A browser release is built from one restored GAPH run directory. The initial
builder accepts only runs whose root `run_manifest.json` reports successful
completion. It also validates required stage manifests, required tables, and
their headers before expensive conversion begins.

The source run stays under `data/source-runs/<run-id>/` and is never rewritten.
Nextflow `work/` is not an input.

## Release Directory

The target layout is:

```text
data/releases/<release-id>/
  manifest.json
  genes.parquet
  taxa.parquet
  variants/
  gene_variants/
  strategy_evidence/
  annotations/
  taxon_support/
```

Only tables supported by the source contract are emitted. The current GAPH
end-to-end output does not preserve exact per-variant supporting taxa, so an
initial release may omit `taxon_support/` and must declare that capability as
unavailable. Missing data must not be represented as an empty successful table.

## Required Provenance

The release manifest records:

- release schema version and release ID;
- source run ID and run-manifest checksum;
- GAPH Git commit and dirty status when available;
- GRCh38 assembly accession;
- enabled strategies and strategy eligibility counts;
- VEP, ClinVar, gnomAD, NCBI taxonomy, and Ensembl source versions;
- confidence-rule identifier or an explicit `unavailable` value;
- every emitted table, row count, partitioning, and checksum;
- builder version and completion timestamp.

## Core Entities

- `gene`: stable gene identity and GRCh38 target interval.
- `variant`: normalized GRCh38 allele identity.
- `gene_variant`: gene-specific target context for a variant.
- `strategy_evidence`: positive exact-ALT support by strategy.
- `annotation`: versioned VEP, ClinVar, and gnomAD interpretation.
- `taxon_support`: positive supporting taxon observations when available.

`ALT not observed` is a detection outcome. It is not stored or displayed as
evidence that an ortholog supports the human reference allele.

## Publication

The builder writes to `<release-id>.partial`, validates the completed artifact,
then renames it to `<release-id>`. Existing releases are never overwritten.
A separate current-release pointer selects which immutable release the API
opens.
