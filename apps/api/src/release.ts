import { createHash } from "node:crypto";
import { readFile, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";

import cumulativeReleaseSchema from "@gaph-browser/contracts/cumulative-release-manifest.schema.json" with {
  type: "json",
};
import releaseManifestSchema from "@gaph-browser/contracts/release-manifest.schema.json" with {
  type: "json",
};
import sourceRunSchema from "@gaph-browser/contracts/source-run-inventory.schema.json" with {
  type: "json",
};
import type { ReleaseSummary } from "@gaph-browser/contracts/api";
import { Ajv2020 } from "ajv/dist/2020.js";

const REQUIRED_TABLES = ["genes", "variants", "gene_variants"] as const;
const OPTIONAL_TABLES = [
  "annotations",
  "strategy_evidence",
  "ortholog_support",
] as const;
type ReleaseTableName =
  | (typeof REQUIRED_TABLES)[number]
  | (typeof OPTIONAL_TABLES)[number];

interface SourceInventory {
  run_id: string;
  strategies: string[];
  counts: {
    input_gene_count: number | null;
    target_gene_count: number | null;
    alignment_gene_count: number | null;
    variant_context_count: number | null;
  };
  sources: {
    target_assembly: {
      accession: string | null;
      name: string | null;
    };
  };
  warnings: Array<{ code: string; message: string }>;
}

interface ReleaseTableManifest {
  name: string;
  relative_path: string;
  row_count: number;
  file_count: number;
  size_bytes: number;
}

interface LegacyReleaseManifest {
  schema_version: 1;
  release_id: string;
  status: "complete";
  created_at: string;
  source: SourceInventory;
  builder: {
    tile_size_bp: number;
  };
  tables: ReleaseTableManifest[];
  capabilities: Record<string, boolean>;
}

interface CumulativeReleaseManifest {
  schema_version: 2;
  release_id: string;
  status: "complete";
  created_at: string;
  builder: { tile_size_bp: number };
  assembly: { accession: string | null; name: string | null };
  strategies: string[];
  counts: {
    input_gene_count: number;
    target_gene_count: number;
    alignment_gene_count: number;
    variant_context_count: number;
  };
  quality: Array<{ code: string; message: string }>;
  shards: Array<{
    shard_id: string;
    run_id: string;
    relative_path: string;
    manifest_sha256: string;
  }>;
  catalogs: Array<{
    name: "genes" | "partitions";
    relative_path: string;
    size_bytes: number;
    sha256: string;
  }>;
  capabilities: Record<string, boolean>;
}

type ReleaseManifest = LegacyReleaseManifest | CumulativeReleaseManifest;

type LegacyFiles = Record<(typeof REQUIRED_TABLES)[number], string[]> &
  Partial<Record<(typeof OPTIONAL_TABLES)[number], string[]>>;

interface LoadedReleaseBase {
  root: string;
  summary: ReleaseSummary;
}

export interface LoadedLegacyRelease extends LoadedReleaseBase {
  kind: "legacy";
  manifest: LegacyReleaseManifest;
  files: LegacyFiles;
}

export interface LoadedCumulativeRelease extends LoadedReleaseBase {
  kind: "cumulative";
  databaseRoot: string;
  manifest: CumulativeReleaseManifest;
  genes: string;
  partitionCatalog: string;
}

export type LoadedRelease = LoadedLegacyRelease | LoadedCumulativeRelease;

export class ReleaseConfigurationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ReleaseConfigurationError";
  }
}

export async function loadRelease(releaseDirectory: string): Promise<LoadedRelease> {
  const requestedRoot = path.resolve(releaseDirectory);
  let root: string;
  try {
    root = await realpath(requestedRoot);
  } catch (error) {
    throw new ReleaseConfigurationError(
      `Release directory is not accessible: ${requestedRoot}: ${errorMessage(error)}`,
    );
  }

  const manifestPath = path.join(root, "manifest.json");
  let rawManifest: unknown;
  try {
    rawManifest = JSON.parse(await readFile(manifestPath, "utf8"));
  } catch (error) {
    throw new ReleaseConfigurationError(
      `Cannot read release manifest ${manifestPath}: ${errorMessage(error)}`,
    );
  }

  const ajv = new Ajv2020({ allErrors: true, strict: true });
  ajv.addSchema(sourceRunSchema);
  const schema = (rawManifest as { schema_version?: unknown }).schema_version === 2
    ? cumulativeReleaseSchema
    : releaseManifestSchema;
  const validateManifest = ajv.compile(schema);
  if (!validateManifest(rawManifest)) {
    const details = ajv.errorsText(validateManifest.errors, { separator: "; " });
    throw new ReleaseConfigurationError(`Invalid release manifest: ${details}`);
  }

  const manifest = rawManifest as unknown as ReleaseManifest;
  if (manifest.release_id !== path.basename(root)) {
    throw new ReleaseConfigurationError(
      `Release ID does not match directory name: ${manifest.release_id} != ${path.basename(root)}`,
    );
  }

  if (manifest.schema_version === 2) {
    return loadCumulativeRelease(root, manifest);
  }

  const tables = new Map(manifest.tables.map((table) => [table.name, table]));
  const files = {} as LegacyFiles;
  for (const name of REQUIRED_TABLES) {
    const table = tables.get(name);
    if (table === undefined) {
      throw new ReleaseConfigurationError(`Release table is missing: ${name}`);
    }
    files[name] = await validateTableFiles(root, table);
  }
  for (const name of OPTIONAL_TABLES) {
    const table = tables.get(name);
    if (table !== undefined) {
      files[name] = await validateTableFiles(root, table);
    }
  }

  validateCapability(manifest, files, "annotations", "annotations");
  validateCapability(manifest, files, "strategy_evidence", "strategy_evidence");
  validateCapability(manifest, files, "ortholog_support", "exact_taxon_support");

  return {
    kind: "legacy",
    root,
    manifest,
    files,
    summary: releaseSummary(manifest),
  };
}

async function loadCumulativeRelease(
  root: string,
  manifest: CumulativeReleaseManifest,
): Promise<LoadedRelease> {
  const databaseRoot = path.dirname(path.dirname(root));
  const catalogs = new Map(manifest.catalogs.map((catalog) => [catalog.name, catalog]));
  const genesCatalog = catalogs.get("genes");
  const partitionCatalog = catalogs.get("partitions");
  if (genesCatalog === undefined || partitionCatalog === undefined) {
    throw new ReleaseConfigurationError("Cumulative release catalogs are incomplete");
  }
  const genes = await validateCatalog(root, genesCatalog);
  const partitions = await validateCatalog(root, partitionCatalog);
  for (const shard of manifest.shards) {
    const shardRoot = path.resolve(databaseRoot, shard.relative_path);
    if (!isWithin(databaseRoot, shardRoot)) {
      throw new ReleaseConfigurationError(
        `Shard path escapes database root: ${shard.relative_path}`,
      );
    }
    const resolvedShard = await realpath(shardRoot);
    if (!isWithin(databaseRoot, resolvedShard)) {
      throw new ReleaseConfigurationError(
        `Shard resolves outside database root: ${shard.relative_path}`,
      );
    }
    const bytes = await readFile(path.join(resolvedShard, "manifest.json"));
    if (createHash("sha256").update(bytes).digest("hex") !== shard.manifest_sha256) {
      throw new ReleaseConfigurationError(`Shard manifest changed: ${shard.shard_id}`);
    }
    const shardManifest = JSON.parse(bytes.toString("utf8")) as LegacyReleaseManifest;
    if (shardManifest.schema_version !== 1 || shardManifest.release_id !== shard.shard_id) {
      throw new ReleaseConfigurationError(`Invalid shard manifest: ${shard.shard_id}`);
    }
  }
  return {
    kind: "cumulative",
    root,
    databaseRoot,
    manifest,
    genes,
    partitionCatalog: partitions,
    summary: releaseSummary(manifest),
  };
}

async function validateCatalog(
  releaseRoot: string,
  catalog: CumulativeReleaseManifest["catalogs"][number],
): Promise<string> {
  const requested = path.resolve(releaseRoot, catalog.relative_path);
  if (!isWithin(releaseRoot, requested)) {
    throw new ReleaseConfigurationError(`Catalog path escapes release: ${catalog.relative_path}`);
  }
  const resolved = await realpath(requested);
  if (!isWithin(releaseRoot, resolved)) {
    throw new ReleaseConfigurationError(
      `Catalog resolves outside release: ${catalog.relative_path}`,
    );
  }
  const bytes = await readFile(resolved);
  if (bytes.byteLength !== catalog.size_bytes) {
    throw new ReleaseConfigurationError(`Catalog size changed: ${catalog.name}`);
  }
  if (createHash("sha256").update(bytes).digest("hex") !== catalog.sha256) {
    throw new ReleaseConfigurationError(`Catalog checksum changed: ${catalog.name}`);
  }
  return resolved;
}

function validateCapability(
  manifest: ReleaseManifest,
  files: Partial<Record<ReleaseTableName, string[]>>,
  table: (typeof OPTIONAL_TABLES)[number],
  capability: string,
): void {
  const advertised = manifest.capabilities[capability] === true;
  const available = files[table] !== undefined;
  if (advertised !== available) {
    throw new ReleaseConfigurationError(
      `Release capability does not match table availability: ${table}`,
    );
  }
}

async function validateTableFiles(
  releaseRoot: string,
  table: ReleaseTableManifest,
): Promise<string[]> {
  const requestedPath = path.resolve(releaseRoot, table.relative_path);
  if (!isWithin(releaseRoot, requestedPath)) {
    throw new ReleaseConfigurationError(
      `Release table path escapes release directory: ${table.relative_path}`,
    );
  }

  let tablePath: string;
  try {
    tablePath = await realpath(requestedPath);
  } catch (error) {
    throw new ReleaseConfigurationError(
      `Release table is not accessible: ${table.relative_path}: ${errorMessage(error)}`,
    );
  }
  if (!isWithin(releaseRoot, tablePath)) {
    throw new ReleaseConfigurationError(
      `Release table resolves outside release directory: ${table.relative_path}`,
    );
  }

  const tableStat = await stat(tablePath);
  const parquetFiles = tableStat.isFile()
    ? [tablePath]
    : await collectParquetFiles(tablePath);
  if (parquetFiles.length !== table.file_count) {
    throw new ReleaseConfigurationError(
      `Release table file count changed for ${table.name}: ` +
        `${parquetFiles.length} != ${table.file_count}`,
    );
  }

  let sizeBytes = 0;
  for (const file of parquetFiles) {
    sizeBytes += (await stat(file)).size;
  }
  if (sizeBytes !== table.size_bytes) {
    throw new ReleaseConfigurationError(
      `Release table size changed for ${table.name}: ${sizeBytes} != ${table.size_bytes}`,
    );
  }
  return parquetFiles.sort();
}

async function collectParquetFiles(directory: string): Promise<string[]> {
  const files: string[] = [];
  const entries = await readdir(directory, { withFileTypes: true });
  for (const entry of entries) {
    const entryPath = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await collectParquetFiles(entryPath)));
    } else if (entry.isFile() && entry.name.endsWith(".parquet")) {
      files.push(entryPath);
    }
  }
  return files;
}

function releaseSummary(manifest: ReleaseManifest): ReleaseSummary {
  if (manifest.schema_version === 2) {
    return {
      releaseId: manifest.release_id,
      createdAt: manifest.created_at,
      sourceRunId: manifest.shards[0]?.run_id ?? manifest.release_id,
      sourceRunIds: manifest.shards.map((shard) => shard.run_id),
      assembly: manifest.assembly,
      strategies: manifest.strategies,
      counts: {
        inputGenes: manifest.counts.input_gene_count,
        targetGenes: manifest.counts.target_gene_count,
        alignmentGenes: manifest.counts.alignment_gene_count,
        variantContexts: manifest.counts.variant_context_count,
      },
      quality: manifest.quality,
      capabilities: manifest.capabilities,
    };
  }
  return {
    releaseId: manifest.release_id,
    createdAt: manifest.created_at,
    sourceRunId: manifest.source.run_id,
    assembly: {
      accession: manifest.source.sources.target_assembly.accession,
      name: manifest.source.sources.target_assembly.name,
    },
    strategies: manifest.source.strategies,
    counts: {
      inputGenes: manifest.source.counts.input_gene_count,
      targetGenes: manifest.source.counts.target_gene_count,
      alignmentGenes: manifest.source.counts.alignment_gene_count,
      variantContexts: manifest.source.counts.variant_context_count,
    },
    quality: manifest.source.warnings,
    capabilities: manifest.capabilities,
  };
}

function isWithin(root: string, candidate: string): boolean {
  return candidate === root || candidate.startsWith(`${root}${path.sep}`);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
