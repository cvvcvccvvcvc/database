# Contracts

This package owns versioned JSON Schemas shared by the Python data pipeline and
the TypeScript API/web application. `source-run-inventory.schema.json` defines
the portable result of validating a restored GAPH run.
`release-manifest.schema.json` describes the immutable Parquet release and its
verified tables, physical layout, checksums, and capabilities.

Generated TypeScript types will be added with the API implementation.
