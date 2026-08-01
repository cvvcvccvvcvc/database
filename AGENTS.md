# AGENTS.md

Minimal project guidance for agents working on GAPH Browser.

## Purpose

GAPH Browser turns completed, scientifically validated GAPH pipeline runs into
immutable releases that can be searched by gene and normalized genomic variant.

## Boundaries

- `data-pipeline/` owns run validation and release construction.
- `packages/contracts/` owns machine-readable cross-language contracts.
- `apps/api/` owns read-only queries and HTTP serialization.
- `apps/web/` owns presentation and browser interaction.
- `data/` contains local large data and is never committed.

The web and API must not parse pipeline TSV files. The data pipeline must not
contain UI or HTTP behavior. GAPH scientific definitions remain owned by the
GAPH pipeline repository and are copied into a release with explicit provenance,
not reimplemented silently here.

## Engineering Rules

1. Prefer the smallest complete vertical slice over speculative abstractions.
2. Do not add empty placeholder modules. Add a directory with its first real
   responsibility, contract, or test.
3. Treat source runs and published releases as immutable.
4. Build releases in a staging directory, validate them, then publish atomically.
5. Keep large fixtures and restored runs out of Git. Commit only compact,
   synthetic contract fixtures.
6. Process large tables with bounded memory; do not load a full candidate table
   into pandas or browser memory.
7. Version every release contract and external annotation source explicitly.
8. Preserve `ALT not observed` as a detection result, never as REF support.
9. Keep API responses stable and typed. The UI consumes the API, not storage.
10. Measure on the 590-gene release before introducing production databases,
    distributed systems, or additional indexes.
