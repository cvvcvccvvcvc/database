# Data Pipeline

This package will validate a completed GAPH run and build an immutable browser
release. Its first implementation milestone is:

```text
validate-run -> inspect source counts -> build small contract fixture release
```

It must process production tables with bounded memory and expose explicit CLI
commands for validation, build, and release verification. It does not serve
HTTP requests and does not import implementation code from `apps/`.
