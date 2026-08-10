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
restored GAPH runs
        |
        v
Python data-pipeline --> immutable Parquet shards --> cumulative release catalog
                                                              |
                                                              v
TypeScript API + DuckDB -- typed read-only queries --> React web application
```

### Data Pipeline

The Python package reads only documented durable run outputs. It converts each
run with bounded memory, verifies counts and checksums, and atomically publishes
an immutable shard. A second bounded operation builds a small cumulative catalog
over compatible shards. It never modifies source runs, shards, or earlier
releases.

### Contracts

JSON Schema is the boundary between Python release construction and TypeScript
serving. Contracts describe release manifests, table schemas, identifiers, and
API payloads. Scientific definitions include their source and version.

### API

The TypeScript API opens one configured release in read-only mode and exposes
fixed gene, variant, search, and release endpoints. SQL and storage paths stay
inside the API data-access module. The API does not contain release-building
logic.

At startup it validates the release catalogs and referenced shard manifests,
rejects paths outside the database root, and builds compact in-memory routing
indexes. Gene queries open only the owning shard and relevant genomic tiles;
variant queries open only the relevant tile across shards. Large data files are
not scanned during startup. Full data checksums remain an explicit audit.
Exact ortholog support is served through a separate paginated variant endpoint
so ordinary evidence queries never materialize an unbounded supporter list.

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

- A source run is immutable archival input.
- A shard is immutable serving data derived from one source run.
- A release is an immutable catalog over one or more compatible shards.
- Extending a release creates a new catalog and never changes prior artifacts.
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
