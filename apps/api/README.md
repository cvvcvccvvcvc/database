# API

The typed, read-only API serves one configured immutable release through
Fastify and the supported DuckDB Node client. It never parses source-run TSV
files.

```bash
GAPH_BROWSER_RELEASE=data/releases/<release-id> pnpm --filter @gaph-browser/api dev
```

Exact positive supporters are paginated separately from aggregate evidence:

```text
GET /api/v1/variants/:variantKey/ortholog-support?limit=100&offset=0
```

Optional `geneId` and `strategy` filters narrow the result without scanning
unrelated genomic tiles.

The server binds to `127.0.0.1:3000` by default. `HOST` and `PORT` may override
that local development address.

Current endpoints:

- `GET /api/v1/release`
- `GET /api/v1/genes?q=BRCA1`
- `GET /api/v1/genes/672?limit=50&offset=0`
- `GET /api/v1/variants/17%3A43050000%3AA%3EG`
