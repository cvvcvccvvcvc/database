# GAPH Browser

GAPH Browser is a read-only exploration layer for versioned GAPH pipeline
releases. It will provide gene and variant pages without coupling the web
application to Nextflow work directories or mutable pipeline internals.

The repository is deliberately split by runtime responsibility:

- `data-pipeline/` converts completed GAPH runs into immutable shards and
  builds cumulative browser releases;
- `packages/contracts/` owns language-neutral release and API contracts;
- `apps/api/` serves read-only genomic queries;
- `apps/web/` contains the React user interface;
- `data/` is local, ignored storage for source runs and generated releases.

See [Architecture](docs/architecture.md) and
[Release Contract](docs/release_contract.md) before adding implementation.

## Status

Completed-run validation, bounded-memory Parquet shards, and cumulative release
catalogs are implemented. A typed, read-only API serves release metadata, gene
and variant search, annotations, and strategy evidence without scanning
unrelated shard partitions.
