# Web

React interface for gene search, gene loci, and normalized variant contexts.
Storage access and scientific transformations remain in the API and release
builder.

During development, start the API on port 3000, then run:

```bash
pnpm --filter @gaph-browser/web dev
```

Vite serves the browser at `http://127.0.0.1:5173` and proxies `/api` to the
local API.
