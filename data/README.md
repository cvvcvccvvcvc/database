# Local Data

Everything below this directory except this file is ignored by Git.

Expected local layout:

```text
data/
  source-runs/<run-id>/   # restored, immutable GAPH run
  shards/<run-id>/        # immutable serving data derived from one run
  releases/<release-id>/  # generated immutable browser release
  runtime/                # rebuildable local catalogs and indexes
```

The default application data root is this directory. A future external disk or
server path can be selected with `GAPH_BROWSER_DATA_DIR` without changing the
release layout.

Do not place secrets, Google Drive credentials, or Nextflow work directories
here.
