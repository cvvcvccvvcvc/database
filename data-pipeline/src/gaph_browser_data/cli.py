"""Command-line entry point for GAPH Browser data preparation."""

from __future__ import annotations

import argparse
import json
import os
import sys
import tempfile
from pathlib import Path
from typing import Sequence

from .errors import RunValidationError
from .source_run import inspect_source_run, validate_source_run


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(prog="gaph-data")
    commands = parser.add_subparsers(dest="command", required=True)

    validate = commands.add_parser(
        "validate-run", help="validate a completed GAPH source run"
    )
    validate.add_argument("--run-dir", type=Path, required=True)

    inspect = commands.add_parser(
        "inspect-run", help="emit a portable inventory for a source run"
    )
    inspect.add_argument("--run-dir", type=Path, required=True)
    inspect.add_argument("--output", type=Path)
    return parser


def main(argv: Sequence[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    try:
        if args.command == "validate-run":
            validate_source_run(args.run_dir)
            print(f"Valid completed GAPH source run: {args.run_dir}")
            return 0

        inventory = inspect_source_run(args.run_dir)
        payload = json.dumps(inventory, indent=2, sort_keys=True) + "\n"
        if args.output is None:
            sys.stdout.write(payload)
        else:
            _write_text_atomic(args.output, payload)
        return 0
    except RunValidationError as error:
        print(f"gaph-data: {error}", file=sys.stderr)
        return 2


def _write_text_atomic(path: Path, payload: str) -> None:
    path = path.expanduser()
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary_name = tempfile.mkstemp(
        dir=path.parent,
        prefix=f".{path.name}.",
        suffix=".tmp",
        text=True,
    )
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            handle.write(payload)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


if __name__ == "__main__":
    raise SystemExit(main())
