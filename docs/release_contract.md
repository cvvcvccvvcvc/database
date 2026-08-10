# Release Contract

## Source Runs And Shards

A completed GAPH run is immutable archival input. The builder accepts only a
run whose root `run_manifest.json` reports successful completion and whose
stage manifests and required table headers satisfy the source contract.

Each accepted run is converted once into an immutable Parquet shard under
`data/shards/<run-id>/`. A shard owns its genes and the corresponding variants,
annotations, and strategy evidence. Source runs remain the canonical archive;
shards are derived serving artifacts and never replace them.

## Cumulative Releases

A release is an immutable catalog over one or more shards:

```text
data/
  shards/
    <run-a>/
      manifest.json
      genes.parquet
      variants/
      gene_variants/
      annotations/
      strategy_evidence/
      ortholog_support/
    <run-b>/
      ...
  releases/
    <release-id>/
      manifest.json
      genes.parquet
      partitions.parquet
```

`genes.parquet` is the cumulative gene catalog and records the owning shard.
`partitions.parquet` maps table, chromosome, 5-Mb tile, and shard to an exact
Parquet file. Large shard tables are referenced, not copied.

The builder rejects duplicate shard IDs, overlapping gene IDs, incompatible
assemblies, strategy sets, ClinVar/gnomAD/VEP sources, and tile sizes. A
normalized variant may occur in multiple genes and shards; this is a valid
many-to-many relationship and is deduplicated only in variant-level views.
Variant keys use `chromosome:position:REF>ALT`. GAPH insertion keys may have an
empty REF and deletion keys may have an empty ALT; both alleles may not be empty.

## Core Entities

- `gene`: stable gene identity, GRCh38 target interval, and owning shard.
- `variant`: normalized GRCh38 allele identity.
- `gene_variant`: gene-specific target context for a variant.
- `strategy_evidence`: positive exact-ALT support by strategy.
- `annotation`: versioned VEP, ClinVar, and gnomAD interpretation.
- `ortholog_support`: exact positive supporter identities by variant, target
  gene, and strategy. NCBI-backed strategies use an ortholog Gene ID; the
  precomputed Ensembl MAF strategy uses its species support unit. Tax ID and
  taxname are retained when supplied by the pipeline.

`ALT not observed` is a detection outcome. It is not evidence that an ortholog
supports the human reference allele.

## Publication

Both shard and release builders write to `<id>.partial`, validate the completed
artifact, and publish it with an atomic rename. Existing artifacts are never
overwritten. Extending release A with a new shard creates release B; release A
and every referenced shard remain unchanged.

A separate current-release setting selects which immutable release the API
opens. Raw runs and built shards should both be backed up: release catalogs are
small and reproducible, but do not contain the complete scientific source data.
