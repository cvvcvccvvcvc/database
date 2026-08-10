import { createHash } from "node:crypto";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { DuckDBInstance } from "@duckdb/node-api";

const RELEASE_ID = "test-release";

export async function createTestRelease(parent: string): Promise<string> {
  const release = path.join(parent, RELEASE_ID);
  const variants = path.join(release, "variants");
  const geneVariants = path.join(release, "gene_variants");
  const annotations = path.join(release, "annotations");
  const strategyEvidence = path.join(release, "strategy_evidence");
  const orthologSupport = path.join(release, "ortholog_support");
  await mkdir(variants, { recursive: true });
  await mkdir(geneVariants, { recursive: true });
  await mkdir(annotations, { recursive: true });
  await mkdir(strategyEvidence, { recursive: true });
  await mkdir(orthologSupport, { recursive: true });

  const instance = await DuckDBInstance.create(":memory:");
  const connection = await instance.connect();
  try {
    await connection.run(`
      COPY (
        SELECT *
        FROM (VALUES
          ('672', 'BRCA1', 'BRCA1 DNA repair associated', 'PROTEIN_CODING',
           '17', 'NC_000017.11', 43044295::BIGINT, 43170245::BIGINT,
           'minus', 125951::BIGINT, 'ENSG00000012048'),
          ('4301', 'AFDN', 'afadin adherens junction formation factor',
           'PROTEIN_CODING', '6', 'NC_000006.12', 167826232::BIGINT,
           167972738::BIGINT, 'plus', 146507::BIGINT, 'ENSG00000130396')
        ) AS genes(
          gene_id, symbol, description, gene_type, chromosome,
          genomic_accession, start1, end1, orientation, sequence_length,
          ensembl_gene_ids
        )
      ) TO ${sqlString(path.join(release, "genes.parquet"))}
        (FORMAT parquet, COMPRESSION zstd)
    `);
    await writePartition(
      connection,
      variants,
      "17",
      8,
      `
        SELECT
          '17:43050000:A>G'::VARCHAR AS variant_key,
          '17'::VARCHAR AS chromosome,
          43050000::BIGINT AS position1,
          'A'::VARCHAR AS ref,
          'G'::VARCHAR AS alt,
          'snv'::VARCHAR AS event_type,
          8::BIGINT AS tile_id
      `,
    );
    await writePartition(
      connection,
      variants,
      "6",
      33,
      `
        SELECT
          '6:167830000:C>'::VARCHAR AS variant_key,
          '6'::VARCHAR AS chromosome,
          167830000::BIGINT AS position1,
          'C'::VARCHAR AS ref,
          ''::VARCHAR AS alt,
          'del'::VARCHAR AS event_type,
          33::BIGINT AS tile_id
      `,
    );
    await writePartition(
      connection,
      geneVariants,
      "17",
      8,
      `
        SELECT
          '17:43050000:A>G'::VARCHAR AS variant_key,
          '672'::VARCHAR AS gene_id,
          '17'::VARCHAR AS chromosome,
          8::BIGINT AS tile_id
      `,
    );
    await writePartition(
      connection,
      annotations,
      "17",
      8,
      annotationQuery("17:43050000:A>G", "672", "17", 8, true),
    );
    await writePartition(
      connection,
      annotations,
      "6",
      33,
      annotationQuery("6:167830000:C>", "4301", "6", 33, false),
    );
    await writePartition(
      connection,
      strategyEvidence,
      "17",
      8,
      strategyQuery("17:43050000:A>G", "672", "17", 8),
    );
    await writePartition(
      connection,
      strategyEvidence,
      "6",
      33,
      strategyQuery("6:167830000:C>", "4301", "6", 33),
    );
    await writePartition(
      connection,
      orthologSupport,
      "17",
      8,
      orthologSupportQuery("17:43050000:A>G", "672", "17", 8),
    );
    await writePartition(
      connection,
      orthologSupport,
      "6",
      33,
      orthologSupportQuery("6:167830000:C>", "4301", "6", 33),
    );
    await writePartition(
      connection,
      geneVariants,
      "6",
      33,
      `
        SELECT
          '6:167830000:C>'::VARCHAR AS variant_key,
          '4301'::VARCHAR AS gene_id,
          '6'::VARCHAR AS chromosome,
          33::BIGINT AS tile_id
      `,
    );
  } finally {
    connection.closeSync();
    instance.closeSync();
  }

  const releaseTables = [
    await releaseTable(release, "genes", "genes.parquet", 2, 1),
    await releaseTable(release, "variants", "variants", 2, 2),
    await releaseTable(
      release,
      "gene_variants",
      "gene_variants",
      2,
      2,
    ),
    await releaseTable(
      release,
      "ortholog_support",
      "ortholog_support",
      4,
      2,
    ),
    await releaseTable(release, "annotations", "annotations", 2, 2),
    await releaseTable(
      release,
      "strategy_evidence",
      "strategy_evidence",
      2,
      2,
    ),
  ];
  await writeFile(
    path.join(release, "manifest.json"),
    `${JSON.stringify(releaseManifest(releaseTables), null, 2)}\n`,
  );
  return release;
}

export async function createCumulativeTestRelease(parent: string): Promise<string> {
  const database = path.join(parent, "database");
  const shard = await createTestRelease(path.join(database, "shards"));
  const release = path.join(database, "releases", "test-cumulative");
  await mkdir(release, { recursive: true });

  const genes = path.join(release, "genes.parquet");
  const partitions = path.join(release, "partitions.parquet");
  const rows: Array<[string, string, number, string, string]> = [];
  for (const table of [
    "variants",
    "gene_variants",
    "annotations",
    "strategy_evidence",
    "ortholog_support",
  ]) {
    for (const [chromosome, tileId] of [["17", 8], ["6", 33]] as const) {
      rows.push([
        table,
        chromosome,
        tileId,
        RELEASE_ID,
        path.relative(
          database,
          path.join(
            shard,
            table,
            `chromosome=${chromosome}`,
            `tile_id=${tileId}`,
            "data.parquet",
          ),
        ),
      ]);
    }
  }
  const instance = await DuckDBInstance.create(":memory:");
  const connection = await instance.connect();
  try {
    await connection.run(`
      COPY (
        SELECT *, ${sqlString(RELEASE_ID)}::VARCHAR AS shard_id
        FROM read_parquet(${sqlString(path.join(shard, "genes.parquet"))})
      ) TO ${sqlString(genes)} (FORMAT parquet, COMPRESSION zstd)
    `);
    await connection.run(
      "CREATE TABLE partitions (table_name VARCHAR, chromosome VARCHAR, " +
      "tile_id BIGINT, shard_id VARCHAR, relative_path VARCHAR)",
    );
    for (const row of rows) {
      await connection.run(
        `INSERT INTO partitions VALUES (${row
          .map((value) => typeof value === "number" ? value : sqlString(value))
          .join(", ")})`,
      );
    }
    await connection.run(
      `COPY partitions TO ${sqlString(partitions)} ` +
      "(FORMAT parquet, COMPRESSION zstd)",
    );
  } finally {
    connection.closeSync();
    instance.closeSync();
  }

  const shardManifest = await readFile(path.join(shard, "manifest.json"));
  const manifest = {
    schema_version: 2,
    release_id: "test-cumulative",
    status: "complete",
    created_at: "2026-08-02T10:00:00Z",
    builder: {
      package: "gaph-browser-data",
      package_version: "0.1.0",
      duckdb_version: "1.5.5",
      tile_size_bp: 5_000_000,
      duration_seconds: 0.1,
    },
    assembly: { accession: "GCF_000001405.40", name: "GRCh38.p14" },
    strategies: ["minimap2_asm20"],
    counts: {
      source_run_count: 1,
      input_gene_count: 2,
      target_gene_count: 2,
      alignment_gene_count: 2,
      variant_context_count: 2,
    },
    quality: [],
    shards: [{
      shard_id: RELEASE_ID,
      run_id: "synthetic_run",
      relative_path: `shards/${RELEASE_ID}`,
      manifest_sha256: createHash("sha256").update(shardManifest).digest("hex"),
    }],
    catalogs: [
      await catalog("genes", "genes.parquet", genes, 2),
      await catalog("partitions", "partitions.parquet", partitions, rows.length),
    ],
    capabilities: {
      genes: true,
      variants: true,
      gene_variants: true,
      annotations: true,
      strategy_evidence: true,
      exact_taxon_support: true,
    },
  };
  await writeFile(path.join(release, "manifest.json"), `${JSON.stringify(manifest, null, 2)}\n`);
  return release;
}

async function catalog(
  name: string,
  relativePath: string,
  file: string,
  rowCount: number,
): Promise<object> {
  const bytes = await readFile(file);
  return {
    name,
    relative_path: relativePath,
    row_count: rowCount,
    size_bytes: bytes.byteLength,
    sha256: createHash("sha256").update(bytes).digest("hex"),
  };
}

interface TestConnection {
  run(sql: string): Promise<unknown>;
}

async function writePartition(
  connection: TestConnection,
  tableDirectory: string,
  chromosome: string,
  tileId: number,
  query: string,
): Promise<void> {
  const directory = path.join(
    tableDirectory,
    `chromosome=${chromosome}`,
    `tile_id=${tileId}`,
  );
  await mkdir(directory, { recursive: true });
  await connection.run(`
    COPY (${query}) TO ${sqlString(path.join(directory, "data.parquet"))}
      (FORMAT parquet, COMPRESSION zstd)
  `);
}

async function releaseTable(
  release: string,
  name: string,
  relativePath: string,
  rowCount: number,
  fileCount: number,
): Promise<Record<string, unknown>> {
  const tablePath = path.join(release, relativePath);
  const files = relativePath.endsWith(".parquet")
    ? [tablePath]
    : [
        path.join(tablePath, "chromosome=17", "tile_id=8", "data.parquet"),
        path.join(tablePath, "chromosome=6", "tile_id=33", "data.parquet"),
      ];
  let sizeBytes = 0;
  for (const file of files) {
    sizeBytes += (await stat(file)).size;
  }
  return {
    name,
    relative_path: relativePath,
    row_count: rowCount,
    file_count: fileCount,
    size_bytes: sizeBytes,
    sha256: "0".repeat(64),
    columns: [{ name: "fixture", type: "VARCHAR" }],
    primary_key: [name === "genes" ? "gene_id" : "variant_key"],
    partitioning: name === "genes" ? [] : ["chromosome", "tile_id"],
  };
}

function releaseManifest(tables: Array<Record<string, unknown>>): object {
  return {
    schema_version: 1,
    release_id: RELEASE_ID,
    status: "complete",
    created_at: "2026-08-01T10:00:00Z",
    source: {
      schema_version: 1,
      run_id: "synthetic_run",
      pipeline: "gaph_v2",
      completion: {
        stage: "all",
        status: "complete",
        success: true,
        exit_status: 0,
        completed_at: "2026-08-01T09:00:00Z",
      },
      provenance: {
        run_manifest_sha256: "a".repeat(64),
        git_commit: "b".repeat(40),
        git_dirty: false,
      },
      counts: {
        input_gene_count: 2,
        target_gene_count: 2,
        alignment_gene_count: 2,
        alignment_task_count: 2,
        variant_context_count: 2,
        event_row_count: 2,
        strategy_evidence_count: 2,
        variant_ortholog_support_count: 4,
      },
      quality: {
        fetch_failure_count: 0,
        alignment_failure_count: 0,
        annotation_failure_count: 0,
        gnomad_region_failure_count: 0,
      },
      strategies: ["minimap2_asm20"],
      sources: {
        target_assembly: {
          accession: "GCF_000001405.40",
          name: "GRCh38.p14",
        },
        ncbi_datasets_versions: ["datasets version: 18.33.1"],
        gnomad: {
          dataset: "gnomad_r4",
          api_url: "https://gnomad.broadinstitute.org/api",
        },
        clinvar: {
          filename: "clinvar.vcf.gz",
          size_bytes: 1234,
          mtime: 1,
        },
        vep: { release: null, backend: null },
      },
      capabilities: {
        bulk_vep: false,
        ortholog_evidence_summary: false,
        taxonomy_summary: false,
        exact_taxon_support: true,
      },
      tables: Array.from({ length: 9 }, (_, index) => ({
        name: `source_${index}`,
        relative_path: `source_${index}.tsv.gz`,
        required: true,
        size_bytes: 1,
        columns: ["id"],
      })),
      warnings: [],
    },
    builder: {
      package: "gaph-browser-data",
      package_version: "0.1.0",
      duckdb_version: "1.5.5",
      tile_size_bp: 5_000_000,
      threads: 2,
      memory_limit_bytes: 134_217_728,
      max_temp_bytes: 1_073_741_824,
      row_group_size: 100_000,
      duration_seconds: 0.1,
    },
    tables,
    capabilities: {
      genes: true,
      variants: true,
      gene_variants: true,
      strategy_evidence: true,
      annotations: true,
      exact_taxon_support: true,
    },
  };
}

function annotationQuery(
  variantKey: string,
  geneId: string,
  chromosome: string,
  tileId: number,
  clinvar: boolean,
): string {
  return `
    SELECT
      ${sqlString(variantKey)}::VARCHAR AS variant_key,
      ${sqlString(geneId)}::VARCHAR AS gene_id,
      'ok'::VARCHAR AS lookup_status,
      3::BIGINT AS support_row_count,
      2::BIGINT AS support_ortholog_count,
      ${clinvar ? "'Pathogenic'" : "NULL"}::VARCHAR AS clinvar_sig,
      ${clinvar ? "2" : "NULL"}::BIGINT AS clinvar_review_stars,
      ${clinvar ? "'12345'" : "NULL"}::VARCHAR AS clinvar_id,
      ${clinvar ? "4" : "NULL"}::BIGINT AS clinvar_scv_count,
      ${clinvar ? "'NM_007294.4:c.1A>G'" : "NULL"}::VARCHAR AS clinvar_hgvs,
      ${clinvar ? "'Hereditary breast cancer'" : "NULL"}::VARCHAR AS clinvar_disease,
      0.00025::DOUBLE AS gnomad_af,
      'joint'::VARCHAR AS gnomad_af_source,
      'missense_variant'::VARCHAR AS gnomad_csq,
      ${sqlString(chromosome)}::VARCHAR AS chromosome,
      ${tileId}::BIGINT AS tile_id
  `;
}

function strategyQuery(
  variantKey: string,
  geneId: string,
  chromosome: string,
  tileId: number,
): string {
  return `
    SELECT
      ${sqlString(variantKey)}::VARCHAR AS variant_key,
      ${sqlString(geneId)}::VARCHAR AS gene_id,
      'minimap2_asm20'::VARCHAR AS strategy,
      3::BIGINT AS alt_support_row_count,
      2::BIGINT AS alt_support_ortholog_count,
      5::BIGINT AS site_aligned_ortholog_count,
      ${sqlString(chromosome)}::VARCHAR AS chromosome,
      ${tileId}::BIGINT AS tile_id
  `;
}

function orthologSupportQuery(
  variantKey: string,
  geneId: string,
  chromosome: string,
  tileId: number,
): string {
  return `
    SELECT *
    FROM (VALUES
      (
        ${sqlString(variantKey)}, ${sqlString(geneId)}, 'minimap2_asm20',
        '101', '10090', 'Mus musculus', 2::BIGINT,
        ${sqlString(chromosome)}, ${tileId}::BIGINT
      ),
      (
        ${sqlString(variantKey)}, ${sqlString(geneId)}, 'minimap2_asm20',
        '102', '10116', 'Rattus norvegicus', 1::BIGINT,
        ${sqlString(chromosome)}, ${tileId}::BIGINT
      )
    ) AS support(
      variant_key, gene_id, strategy, ortholog_gene_id, tax_id, taxname,
      support_row_count, chromosome, tile_id
    )
  `;
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}
