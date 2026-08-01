# Architecture

## Objective

GAPH Browser is a release-oriented, read-only genomic evidence browser. Its
primary user journeys are:

1. Search for a gene and inspect its structure, variant distribution, evidence,
   annotations, and strategy QC.
2. Search for a normalized GRCh38 variant and inspect gene context, VEP,
   ClinVar, gnomAD, strategy support, confidence, and supporting taxa.

The browser is not a workflow controller, analytics notebook, or replacement
for the durable GAPH run archive.

## Component Boundaries

```text
restored GAPH run
        |
        v
Python data-pipeline -- validates and builds --> immutable Parquet release
                                                        |
                                                        v
TypeScript API + DuckDB -- typed read-only queries --> React web application
```

### Data Pipeline

The Python package reads only documented durable run outputs. It validates
manifests and table contracts, converts data with bounded memory, writes a
staged release, verifies counts and checksums, and atomically publishes the
release. It never modifies the source run.

### Contracts

JSON Schema is the boundary between Python release construction and TypeScript
serving. Contracts describe release manifests, table schemas, identifiers, and
API payloads. Scientific definitions include their source and version.

### API

The TypeScript API opens one configured release in read-only mode and exposes
fixed gene, variant, search, and release endpoints. SQL and storage paths stay
inside the API data-access module. The API does not contain release-building
logic.

At startup it validates the release manifest, rejects paths outside the
release directory, and verifies each table's recorded file count and byte
size. Full checksums remain available for an explicit release audit rather
than being recomputed on every server start.

### Web

The React application consumes only typed API responses. It owns navigation,
filter controls, genomic plots, tables, loading states, and error presentation.
It never receives local file paths or queries Parquet directly.

## Storage Model

Parquet with ZSTD compression is the canonical portable release format. Large
fact tables are partitioned by reference contig and 5-Mb genomic tile. A
20-gene benchmark selected this lower-file-count default; it must be measured
again on the 590-gene release before the API storage contract is frozen.
DuckDB is the initial query engine because the workload is immutable and
read-heavy.

The first deployment is local. PostgreSQL, Elasticsearch, distributed compute,
authentication, and cloud deployment are intentionally deferred until measured
traffic or data volume requires them.

## Release Semantics

- A source run is immutable input.
- A release is immutable output with a unique ID and checksummed manifest.
- Rebuilding from identical inputs and builder configuration must produce the
  same logical rows.
- An incomplete or invalid build is never selected as the current release.
- Switching the current release is separate from building it.

## Technology Split

- Scientific transformation: Python 3.12 and DuckDB.
- Browser API: TypeScript on Node.js 24 with the supported DuckDB Node client.
- User interface: React and TypeScript.
- Cross-language contracts: JSON Schema.

This mirrors the useful boundary in gnomAD Browser between data preparation,
API, and web UI without copying its cloud-scale infrastructure.
