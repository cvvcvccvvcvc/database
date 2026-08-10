# Data Pipeline

This Python package validates completed GAPH runs and will build immutable
browser releases. Validate a restored run without scanning its table rows:

```bash
PYTHONPATH=data-pipeline/src python -m gaph_browser_data.cli validate-run \
  --run-dir data/source-runs/<run-id>
```

Write its portable inventory atomically:

```bash
PYTHONPATH=data-pipeline/src python -m gaph_browser_data.cli inspect-run \
  --run-dir data/source-runs/<run-id> \
  --output data/runtime/source-inventories/<run-id>.json
```

The inventory records table schemas, source versions, scientific counts,
quality warnings, and optional capabilities. It contains no absolute source
paths and is cheap to produce even for very large runs. This package does not
serve HTTP requests or import implementation code from `apps/`.

Build one immutable Parquet shard from a validated run. The existing
`build-release` command is retained because these version-1 artifacts can also
be opened directly by the API:

```bash
PYTHONPATH=data-pipeline/src python -m gaph_browser_data.cli build-release \
  --run-dir data/source-runs/<run-id> \
  --releases-dir data/shards \
  --release-id <run-id>
```

The builder emits `genes`, `variants`, `gene_variants`, annotations, and
strategy evidence; verifies their keys and counts; and publishes only after
every check succeeds.

When the source run supplies `annotation/variant_ortholog_support/*.parquet`,
the shard also contains a chromosome/tile-partitioned `ortholog_support` table.
The builder checks its row count and reconciles exact supporters and observation
counts with `variant_strategy_support.tsv.gz`.

Build a lightweight cumulative release over one or more shards:

```bash
PYTHONPATH=data-pipeline/src python -m gaph_browser_data.cli \
  build-cumulative-release \
  --shard-dir data/shards/<run-a> \
  --shard-dir data/shards/<run-b> \
  --releases-dir data/releases \
  --release-id <release-id>
```

To extend an existing release, pass it as the base and list only new shards:

```bash
PYTHONPATH=data-pipeline/src python -m gaph_browser_data.cli \
  build-cumulative-release \
  --base-release data/releases/<previous-release> \
  --shard-dir data/shards/<new-run> \
  --releases-dir data/releases \
  --release-id <new-release>
```

The cumulative release stores only a gene catalog, a partition catalog, and
checksummed shard references. It does not copy the large Parquet tables.
