import { readFile, readdir, realpath, stat } from "node:fs/promises";
import path from "node:path";

import releaseManifestSchema from "@gaph-browser/contracts/release-manifest.schema.json" with {
  type: "json",
};
import sourceRunSchema from "@gaph-browser/contracts/source-run-inventory.schema.json" with {
  type: "json",
};
import type { ReleaseSummary } from "@gaph-browser/contracts/api";
import { Ajv2020 } from "ajv/dist/2020.js";

const REQUIRED_TABLES = ["genes", "variants", "gene_variants"] as const;
const OPTIONAL_TABLES = ["annotations", "strategy_evidence"] as const;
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

interface ReleaseManifest {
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

export interface LoadedRelease {
  root: string;
  manifest: ReleaseManifest;
  files: Record<(typeof REQUIRED_TABLES)[number], string[]> &
    Partial<Record<(typeof OPTIONAL_TABLES)[number], string[]>>;
  summary: ReleaseSummary;
}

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
  const validateManifest = ajv.compile(releaseManifestSchema);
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

  const tables = new Map(manifest.tables.map((table) => [table.name, table]));
  const files = {} as LoadedRelease["files"];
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

  validateCapability(manifest, files, "annotations");
  validateCapability(manifest, files, "strategy_evidence");

  return {
    root,
    manifest,
    files,
    summary: releaseSummary(manifest),
  };
}

function validateCapability(
  manifest: ReleaseManifest,
  files: Partial<Record<ReleaseTableName, string[]>>,
  name: (typeof OPTIONAL_TABLES)[number],
): void {
  const advertised = manifest.capabilities[name] === true;
  const available = files[name] !== undefined;
  if (advertised !== available) {
    throw new ReleaseConfigurationError(
      `Release capability does not match table availability: ${name}`,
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
