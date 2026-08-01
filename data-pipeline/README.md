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
  --output data/source-runs/<run-id>/browser-source-inventory.json
```

The inventory records table schemas, source versions, scientific counts,
quality warnings, and optional capabilities. It contains no absolute source
paths and is cheap to produce even for very large runs. This package does not
serve HTTP requests or import implementation code from `apps/`.
