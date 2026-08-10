"""Build a lightweight cumulative release catalog from immutable run shards."""

from __future__ import annotations

import hashlib
import json
import os
import re
import tempfile
import time
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import duckdb

from .errors import ReleaseBuildError
from .release_builder import RELEASE_ID_PATTERN


PARTITIONED_TABLES = (
    "variants",
    "gene_variants",
    "annotations",
    "strategy_evidence",
    "ortholog_support",
)
REQUIRED_PARTITIONED_TABLES = PARTITIONED_TABLES[:-1]
PARTITION_PATTERN = re.compile(r"chromosome=([^/]+)/tile_id=([0-9]+)")


def build_cumulative_release(
    *,
    shard_dirs: list[Path],
    releases_dir: Path,
    release_id: str,
    base_release: Path | None = None,
) -> Path:
    """Validate shards and atomically publish their cumulative catalog."""

    if not RELEASE_ID_PATTERN.fullmatch(release_id):
        raise ReleaseBuildError("Invalid release_id")
    if not shard_dirs:
        raise ReleaseBuildError("At least one new shard directory is required")

    releases_dir = releases_dir.expanduser().resolve()
    database_root = releases_dir.parent
    releases_dir.mkdir(parents=True, exist_ok=True)
    final_dir = releases_dir / release_id
    partial_dir = releases_dir / f"{release_id}.partial"
    if final_dir.exists():
        raise ReleaseBuildError(f"Release already exists: {final_dir}")
    if partial_dir.exists():
        raise ReleaseBuildError(f"Partial release already exists: {partial_dir}")

    inherited = _load_base_shards(base_release, database_root)
    shards = inherited + [_load_shard(path, database_root) for path in shard_dirs]
    _validate_compatible(shards)
    partial_dir.mkdir()
    started = time.perf_counter()
    try:
        catalogs = [
            _write_gene_catalog(partial_dir, shards),
            _write_partition_catalog(partial_dir, database_root, shards),
        ]
        source = shards[0]["manifest"]["source"]
        manifest = {
            "schema_version": 2,
            "release_id": release_id,
            "status": "complete",
            "created_at": datetime.now(UTC).isoformat(),
            "builder": {
                "package": "gaph-browser-data",
                "package_version": "0.1.0",
                "duckdb_version": duckdb.__version__,
                "tile_size_bp": shards[0]["manifest"]["builder"]["tile_size_bp"],
                "duration_seconds": round(time.perf_counter() - started, 3),
            },
            "assembly": source["sources"]["target_assembly"],
            "strategies": source["strategies"],
            "counts": _aggregate_counts(shards),
            "quality": _aggregate_warnings(shards),
            "shards": [
                {
                    "shard_id": shard["id"],
                    "run_id": shard["manifest"]["source"]["run_id"],
                    "relative_path": shard["relative_path"],
                    "manifest_sha256": shard["manifest_sha256"],
                }
                for shard in shards
            ],
            "catalogs": catalogs,
            "capabilities": _shared_capabilities(shards),
        }
        _write_json_atomic(partial_dir / "manifest.json", manifest)
        os.replace(partial_dir, final_dir)
        return final_dir
    except ReleaseBuildError:
        raise
    except (KeyError, TypeError, duckdb.Error, OSError) as error:
        raise ReleaseBuildError(f"Cumulative release build failed: {error}") from error


def _load_shard(path: Path, database_root: Path) -> dict[str, Any]:
    shard_dir = path.expanduser().resolve()
    if not shard_dir.is_relative_to(database_root):
        raise ReleaseBuildError(
            f"Shard must be inside database root {database_root}: {shard_dir}"
        )
    manifest_path = shard_dir / "manifest.json"
    try:
        manifest_bytes = manifest_path.read_bytes()
        manifest = json.loads(manifest_bytes)
    except (OSError, json.JSONDecodeError) as error:
        raise ReleaseBuildError(f"Cannot read shard manifest {manifest_path}: {error}")
    if manifest.get("schema_version") != 1 or manifest.get("status") != "complete":
        raise ReleaseBuildError(f"Not a complete version-1 shard: {shard_dir}")
    if manifest.get("release_id") != shard_dir.name:
        raise ReleaseBuildError(f"Shard ID does not match directory name: {shard_dir}")
    tables = {table["name"]: table for table in manifest.get("tables", [])}
    missing = {"genes", *REQUIRED_PARTITIONED_TABLES} - tables.keys()
    if missing:
        raise ReleaseBuildError(
            f"Shard {shard_dir.name} is missing tables: {', '.join(sorted(missing))}"
        )
    return {
        "id": shard_dir.name,
        "path": shard_dir,
        "relative_path": shard_dir.relative_to(database_root).as_posix(),
        "manifest": manifest,
        "manifest_sha256": hashlib.sha256(manifest_bytes).hexdigest(),
        "tables": tables,
    }


def _load_base_shards(
    base_release: Path | None, database_root: Path
) -> list[dict[str, Any]]:
    if base_release is None:
        return []
    release_dir = base_release.expanduser().resolve()
    if not release_dir.is_relative_to(database_root):
        raise ReleaseBuildError(
            f"Base release must be inside database root {database_root}: {release_dir}"
        )
    try:
        manifest = json.loads((release_dir / "manifest.json").read_text())
    except (OSError, json.JSONDecodeError) as error:
        raise ReleaseBuildError(f"Cannot read base release {release_dir}: {error}")
    if (
        manifest.get("schema_version") != 2
        or manifest.get("status") != "complete"
        or manifest.get("release_id") != release_dir.name
    ):
        raise ReleaseBuildError(f"Not a complete cumulative release: {release_dir}")
    return [
        _load_shard(database_root / shard["relative_path"], database_root)
        for shard in manifest["shards"]
    ]


def _validate_compatible(shards: list[dict[str, Any]]) -> None:
    identifiers = [shard["id"] for shard in shards]
    if len(set(identifiers)) != len(identifiers):
        raise ReleaseBuildError("A shard was supplied more than once")
    baseline = _compatibility_key(shards[0]["manifest"])
    for shard in shards[1:]:
        if _compatibility_key(shard["manifest"]) != baseline:
            raise ReleaseBuildError(
                f"Shard {shard['id']} is scientifically incompatible with {identifiers[0]}"
            )


def _compatibility_key(manifest: dict[str, Any]) -> tuple[Any, ...]:
    source = manifest["source"]
    sources = source["sources"]
    clinvar = sources["clinvar"]
    vep = sources["vep"]
    return (
        manifest["builder"]["tile_size_bp"],
        tuple(sorted(source["strategies"])),
        sources["target_assembly"]["accession"],
        sources["target_assembly"]["name"],
        sources["gnomad"]["dataset"],
        clinvar["filename"],
        clinvar["size_bytes"],
        clinvar["mtime"],
        vep["release"],
        vep["backend"],
    )


def _write_gene_catalog(
    release_dir: Path, shards: list[dict[str, Any]]
) -> dict[str, Any]:
    database = release_dir / ".catalog.duckdb"
    connection = duckdb.connect(str(database))
    try:
        for index, shard in enumerate(shards):
            genes = shard["path"] / shard["tables"]["genes"]["relative_path"]
            verb = "CREATE TABLE genes AS" if index == 0 else "INSERT INTO genes"
            connection.execute(
                f"{verb} SELECT *, ?::VARCHAR AS shard_id FROM read_parquet(?)",
                [shard["id"], str(genes)],
            )
        conflicts = connection.execute(
            """
            SELECT gene_id, string_agg(shard_id, ', ' ORDER BY shard_id)
            FROM genes GROUP BY gene_id HAVING count(*) > 1
            ORDER BY try_cast(gene_id AS UBIGINT), gene_id LIMIT 10
            """
        ).fetchall()
        if conflicts:
            details = "; ".join(f"{gene}: {owners}" for gene, owners in conflicts)
            raise ReleaseBuildError(f"Gene IDs overlap between shards: {details}")
        target = release_dir / "genes.parquet"
        connection.execute(
            "COPY (SELECT * FROM genes ORDER BY try_cast(gene_id AS UBIGINT), gene_id) "
            "TO ? (FORMAT parquet, COMPRESSION zstd)",
            [str(target)],
        )
        row_count = connection.execute("SELECT count(*) FROM genes").fetchone()[0]
    finally:
        connection.close()
        database.unlink(missing_ok=True)
        (release_dir / ".catalog.duckdb.wal").unlink(missing_ok=True)
    return _catalog_manifest(release_dir, "genes", "genes.parquet", row_count)


def _write_partition_catalog(
    release_dir: Path, database_root: Path, shards: list[dict[str, Any]]
) -> dict[str, Any]:
    rows: list[tuple[str, str, int, str, str]] = []
    for shard in shards:
        for table_name in PARTITIONED_TABLES:
            if table_name not in shard["tables"]:
                continue
            table_root = shard["path"] / shard["tables"][table_name]["relative_path"]
            for file in sorted(table_root.rglob("*.parquet")):
                relative = file.relative_to(database_root).as_posix()
                match = PARTITION_PATTERN.search(relative)
                if match is None:
                    raise ReleaseBuildError(f"Invalid partition path: {relative}")
                rows.append(
                    (table_name, match.group(1), int(match.group(2)), shard["id"], relative)
                )
    target = release_dir / "partitions.parquet"
    connection = duckdb.connect()
    try:
        connection.execute(
            "CREATE TABLE partitions (table_name VARCHAR, chromosome VARCHAR, "
            "tile_id BIGINT, shard_id VARCHAR, relative_path VARCHAR)"
        )
        connection.executemany("INSERT INTO partitions VALUES (?, ?, ?, ?, ?)", rows)
        connection.execute(
            "COPY (SELECT * FROM partitions ORDER BY table_name, chromosome, "
            "tile_id, shard_id, relative_path) TO ? (FORMAT parquet, COMPRESSION zstd)",
            [str(target)],
        )
    finally:
        connection.close()
    return _catalog_manifest(release_dir, "partitions", "partitions.parquet", len(rows))


def _aggregate_counts(shards: list[dict[str, Any]]) -> dict[str, int]:
    counts = [shard["manifest"]["source"]["counts"] for shard in shards]
    return {
        "source_run_count": len(shards),
        "input_gene_count": sum(value["input_gene_count"] or 0 for value in counts),
        "target_gene_count": sum(value["target_gene_count"] or 0 for value in counts),
        "alignment_gene_count": sum(value["alignment_gene_count"] or 0 for value in counts),
        "variant_context_count": sum(value["variant_context_count"] or 0 for value in counts),
    }


def _shared_capabilities(shards: list[dict[str, Any]]) -> dict[str, bool]:
    names = shards[0]["manifest"]["capabilities"]
    return {
        name: all(shard["manifest"]["capabilities"].get(name) is True for shard in shards)
        for name in names
    }


def _aggregate_warnings(shards: list[dict[str, Any]]) -> list[dict[str, str]]:
    return [
        {
            "code": f"{shard['id']}.{warning['code']}",
            "message": f"{shard['id']}: {warning['message']}",
        }
        for shard in shards
        for warning in shard["manifest"]["source"]["warnings"]
    ]


def _catalog_manifest(
    release_dir: Path, name: str, relative_path: str, row_count: int
) -> dict[str, Any]:
    path = release_dir / relative_path
    return {
        "name": name,
        "relative_path": relative_path,
        "row_count": row_count,
        "size_bytes": path.stat().st_size,
        "sha256": _sha256(path),
    }


def _sha256(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1024 * 1024), b""):
            digest.update(chunk)
    return digest.hexdigest()


def _write_json_atomic(path: Path, payload: dict[str, Any]) -> None:
    descriptor, temporary_name = tempfile.mkstemp(
        dir=path.parent, prefix=f".{path.name}.", suffix=".tmp", text=True
    )
    temporary = Path(temporary_name)
    try:
        with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
            json.dump(payload, handle, indent=2, sort_keys=True)
            handle.write("\n")
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)
