# Contracts

This package owns versioned JSON Schemas shared by the Python data pipeline and
the TypeScript API/web application. `source-run-inventory.schema.json` defines
the portable result of validating a restored GAPH run.
`release-manifest.schema.json` describes a directly servable version-1
single-run artifact. `cumulative-release-manifest.schema.json` describes the
version-2 catalog over immutable run shards.
`api-v1.schema.json` defines the release, gene search/detail, variant detail,
and error response bodies served by the first API version.

The API keeps matching strict TypeScript response types and validates the
machine-readable schemas in integration tests.
