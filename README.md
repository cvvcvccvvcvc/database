# GAPH Browser

GAPH Browser is a read-only exploration layer for versioned GAPH pipeline
releases. It will provide gene and variant pages without coupling the web
application to Nextflow work directories or mutable pipeline internals.

The repository is deliberately split by runtime responsibility:

- `data-pipeline/` validates a completed GAPH run and builds an immutable
  browser release;
- `packages/contracts/` owns language-neutral release and API contracts;
- `apps/api/` serves read-only genomic queries;
- `apps/web/` contains the React user interface;
- `data/` is local, ignored storage for source runs and generated releases.

See [Architecture](docs/architecture.md) and
[Release Contract](docs/release_contract.md) before adding implementation.

## Status

Completed-run validation and the first bounded-memory Parquet release slice
(`genes`, `variants`, and `gene_variants`) are implemented. A typed, read-only
API now serves release metadata, gene search/detail, and variant detail. The
next milestone is the first web interface over these endpoints.
