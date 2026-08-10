import { DuckDBInstance } from "@duckdb/node-api";
import path from "node:path";
import type {
  ExploreResponse,
  Gene,
  GeneSearchResponse,
  OrthologSupport,
  StrategyEvidence,
  Variant,
  VariantContextEvidence,
} from "@gaph-browser/contracts/api";

import type { LoadedRelease } from "./release.js";

const VARIANT_KEY_PATTERN = /^([^:]+):([1-9][0-9]*):([^>]*)>(.*)$/;
type PartitionedTable =
  | "variants"
  | "gene_variants"
  | "annotations"
  | "strategy_evidence"
  | "ortholog_support";
interface PartitionIndex {
  byTable: Map<PartitionedTable, string[]>;
  byLocation: Map<string, string[]>;
  byShardLocation: Map<string, string[]>;
}

export interface VariantLocation {
  chromosome: string;
  tileId: number;
}

export interface ParsedVariantQuery extends VariantLocation {
  position1: number;
  ref: string | null;
  alt: string | null;
}

export class ReleaseRepository {
  private constructor(
    private readonly instance: DuckDBInstance,
    private readonly release: LoadedRelease,
    private readonly relations: {
      genes: string;
      variants: string | null;
      geneVariants: string | null;
      annotations: string | null;
      strategyEvidence: string | null;
      orthologSupport: string | null;
    },
    private readonly partitionFiles: PartitionIndex | null,
  ) {}

  static async open(release: LoadedRelease): Promise<ReleaseRepository> {
    const instance = await DuckDBInstance.create(":memory:", {
      threads: "4",
      memory_limit: "1GB",
    });
    const partitionFiles = release.kind === "legacy"
      ? null
      : await loadPartitionFiles(
          instance,
          release.partitionCatalog,
          release.databaseRoot,
        );
    const genes = release.kind === "legacy" ? release.files.genes : [release.genes];
    return new ReleaseRepository(instance, release, {
      genes: parquetRelation(genes),
      variants: release.kind === "legacy" ? parquetRelation(release.files.variants) : null,
      geneVariants: release.kind === "legacy"
        ? parquetRelation(release.files.gene_variants)
        : null,
      annotations: release.kind === "legacy"
        ? optionalParquetRelation(release.files.annotations)
        : null,
      strategyEvidence: release.kind === "legacy"
        ? optionalParquetRelation(release.files.strategy_evidence)
        : null,
      orthologSupport: release.kind === "legacy"
        ? optionalParquetRelation(release.files.ortholog_support)
        : null,
    }, partitionFiles);
  }

  close(): void {
    this.instance.closeSync();
  }

  async getExploreExamples(limit: number): Promise<ExploreResponse> {
    const connection = await this.instance.connect();
    try {
      const genes = await readRows(
        connection,
        `
        SELECT ${geneSelect()}
        FROM ${this.relations.genes}
        ORDER BY try_cast(gene_id AS UBIGINT), gene_id
        LIMIT $limit
        `,
        { limit },
      );
      const variants = await readRows(
        connection,
        `
        SELECT DISTINCT ${variantSelect()}
        FROM ${this.exampleRelation("variants")}
        ORDER BY variant_key
        LIMIT $limit
        `,
        { limit },
      );
      return {
        genes: genes.map(geneFromRow),
        variants: variants.map(variantFromRow),
      };
    } finally {
      connection.closeSync();
    }
  }

  async searchGenes(query: string, limit: number): Promise<GeneSearchResponse> {
    const escaped = escapeLike(query);
    const filterValues = {
      query,
      contains: `%${escaped}%`,
    };
    const listValues = {
      ...filterValues,
      prefix: `${escaped}%`,
      limit,
    };
    const where = `
      gene_id = $query
      OR symbol ILIKE $contains ESCAPE '\\'
      OR description ILIKE $contains ESCAPE '\\'
    `;
    const connection = await this.instance.connect();
    try {
      const totalRows = await readRows(
        connection,
        `SELECT count(*) AS total FROM ${this.relations.genes} WHERE ${where}`,
        filterValues,
      );
      const rows = await readRows(
        connection,
        `
        SELECT ${geneSelect()}
        FROM ${this.relations.genes}
        WHERE ${where}
        ORDER BY
          CASE
            WHEN gene_id = $query THEN 0
            WHEN upper(symbol) = upper($query) THEN 1
            WHEN symbol ILIKE $prefix ESCAPE '\\' THEN 2
            ELSE 3
          END,
          symbol NULLS LAST,
          try_cast(gene_id AS UBIGINT),
          gene_id
        LIMIT $limit
        `,
        listValues,
      );
      return {
        items: rows.map(geneFromRow),
        total: integerValue(totalRows[0], "total"),
      };
    } finally {
      connection.closeSync();
    }
  }

  async searchVariants(
    query: ParsedVariantQuery,
    limit: number,
  ): Promise<{ variants: Variant[]; total: number }> {
    const alleleFilter =
      query.ref === null ? "" : "AND ref = $ref AND alt = $alt";
    const locationValues = {
      chromosome: query.chromosome,
      tileId: query.tileId,
      position1: query.position1,
    };
    const values =
      query.ref === null
        ? locationValues
        : { ...locationValues, ref: query.ref, alt: query.alt ?? "" };
    const connection = await this.instance.connect();
    try {
      const totalRows = await readRows(
        connection,
        `
        SELECT count(DISTINCT variant_key) AS total
        FROM ${this.tableRelation("variants", query.chromosome, [query.tileId])}
        WHERE chromosome = $chromosome
          AND tile_id = $tileId
          AND position1 = $position1
          ${alleleFilter}
        `,
        values,
      );
      const rows = await readRows(
        connection,
        `
        SELECT DISTINCT ${variantSelect()}
        FROM ${this.tableRelation("variants", query.chromosome, [query.tileId])}
        WHERE chromosome = $chromosome
          AND tile_id = $tileId
          AND position1 = $position1
          ${alleleFilter}
        ORDER BY ref, alt, variant_key
        LIMIT $limit
        `,
        { ...values, limit },
      );
      return {
        variants: rows.map(variantFromRow),
        total: integerValue(totalRows[0], "total"),
      };
    } finally {
      connection.closeSync();
    }
  }

  async getGene(geneId: string): Promise<Gene | null> {
    const connection = await this.instance.connect();
    try {
      const rows = await readRows(
        connection,
        `SELECT ${geneSelect()} FROM ${this.relations.genes} WHERE gene_id = $geneId`,
        { geneId },
      );
      return rows[0] === undefined ? null : geneFromRow(rows[0]);
    } finally {
      connection.closeSync();
    }
  }

  async getGeneVariants(
    gene: Gene,
    limit: number,
    offset: number,
  ): Promise<{ variants: Variant[]; total: number }> {
    const shardId = await this.geneShardId(gene.geneId);
    const tiles = tileRange(gene.start1, gene.end1, this.release.manifest.builder.tile_size_bp);
    const geneVariants = this.tableRelation("gene_variants", gene.chromosome, tiles, shardId);
    const variants = this.tableRelation("variants", gene.chromosome, tiles, shardId);
    const filterValues = {
      geneId: gene.geneId,
      chromosome: gene.chromosome,
    };
    const listValues = {
      ...filterValues,
      limit,
      offset,
    };
    const connection = await this.instance.connect();
    try {
      const totalRows = await readRows(
        connection,
        `
        SELECT count(*) AS total
        FROM ${geneVariants}
        WHERE gene_id = $geneId AND chromosome = $chromosome
        `,
        filterValues,
      );
      const rows = await readRows(
        connection,
        `
        SELECT ${variantSelect("variant")}
        FROM ${geneVariants} AS context
        JOIN ${variants} AS variant USING (variant_key)
        WHERE context.gene_id = $geneId
          AND context.chromosome = $chromosome
        ORDER BY variant.position1, variant.ref, variant.alt, variant.variant_key
        LIMIT $limit OFFSET $offset
        `,
        listValues,
      );
      return {
        variants: rows.map(variantFromRow),
        total: integerValue(totalRows[0], "total"),
      };
    } finally {
      connection.closeSync();
    }
  }

  async getVariant(variantKey: string): Promise<Variant | null> {
    const location = this.variantLocation(variantKey);
    const variants = this.tableRelation("variants", location.chromosome, [location.tileId]);
    const connection = await this.instance.connect();
    try {
      const rows = await readRows(
        connection,
        `
        SELECT DISTINCT ${variantSelect()}
        FROM ${variants}
        WHERE variant_key = $variantKey
          AND chromosome = $chromosome
          AND tile_id = $tileId
        `,
        { variantKey, ...location },
      );
      return rows[0] === undefined ? null : variantFromRow(rows[0]);
    } finally {
      connection.closeSync();
    }
  }

  async getVariantGenes(variantKey: string): Promise<Gene[]> {
    const location = this.variantLocation(variantKey);
    const geneVariants = this.tableRelation(
      "gene_variants",
      location.chromosome,
      [location.tileId],
    );
    const connection = await this.instance.connect();
    try {
      const rows = await readRows(
        connection,
        `
        SELECT ${geneSelect("gene")}
        FROM ${geneVariants} AS context
        JOIN ${this.relations.genes} AS gene USING (gene_id)
        WHERE context.variant_key = $variantKey
          AND context.chromosome = $chromosome
          AND context.tile_id = $tileId
        ORDER BY try_cast(gene.gene_id AS UBIGINT), gene.gene_id
        `,
        { variantKey, ...location },
      );
      return rows.map(geneFromRow);
    } finally {
      connection.closeSync();
    }
  }

  hasEvidence(): boolean {
    return this.release.manifest.capabilities.annotations === true &&
      this.release.manifest.capabilities.strategy_evidence === true;
  }

  hasOrthologSupport(): boolean {
    return this.release.manifest.capabilities.exact_taxon_support === true;
  }

  async getGeneEvidence(
    gene: Gene,
    limit: number,
    offset: number,
  ): Promise<VariantContextEvidence[]> {
    this.requireEvidence();
    const shardId = await this.geneShardId(gene.geneId);
    const tiles = tileRange(gene.start1, gene.end1, this.release.manifest.builder.tile_size_bp);
    const annotations = this.tableRelation("annotations", gene.chromosome, tiles, shardId);
    const variants = this.tableRelation("variants", gene.chromosome, tiles, shardId);
    const strategyEvidence = this.tableRelation(
      "strategy_evidence",
      gene.chromosome,
      tiles,
      shardId,
    );
    const values = {
      geneId: gene.geneId,
      chromosome: gene.chromosome,
      limit,
      offset,
    };
    const selected = `
      SELECT annotation.*
      FROM ${annotations} AS annotation
      JOIN ${variants} AS variant USING (variant_key)
      WHERE annotation.gene_id = $geneId
        AND annotation.chromosome = $chromosome
      ORDER BY variant.position1, variant.ref, variant.alt, variant.variant_key
      LIMIT $limit OFFSET $offset
    `;
    const connection = await this.instance.connect();
    try {
      const annotations = await readRows(
        connection,
        `SELECT ${annotationSelect()} FROM (${selected}) AS annotation`,
        values,
      );
      const strategies = await readRows(
        connection,
        `
        WITH selected AS (${selected})
        SELECT ${strategySelect("evidence")}
        FROM ${strategyEvidence} AS evidence
        JOIN selected USING (variant_key, gene_id)
        ORDER BY evidence.variant_key, evidence.strategy
        `,
        values,
      );
      return evidenceFromRows(annotations, strategies);
    } finally {
      connection.closeSync();
    }
  }

  async getVariantEvidence(
    variantKey: string,
  ): Promise<VariantContextEvidence[]> {
    this.requireEvidence();
    const location = this.variantLocation(variantKey);
    const annotationRelation = this.tableRelation(
      "annotations",
      location.chromosome,
      [location.tileId],
    );
    const strategyEvidence = this.tableRelation(
      "strategy_evidence",
      location.chromosome,
      [location.tileId],
    );
    const values = { variantKey, ...location };
    const connection = await this.instance.connect();
    try {
      const annotations = await readRows(
        connection,
        `
        SELECT ${annotationSelect()}
        FROM ${annotationRelation}
        WHERE variant_key = $variantKey
          AND chromosome = $chromosome
          AND tile_id = $tileId
        ORDER BY gene_id
        `,
        values,
      );
      const strategies = await readRows(
        connection,
        `
        SELECT ${strategySelect()}
        FROM ${strategyEvidence}
        WHERE variant_key = $variantKey
          AND chromosome = $chromosome
          AND tile_id = $tileId
        ORDER BY gene_id, strategy
        `,
        values,
      );
      return evidenceFromRows(annotations, strategies);
    } finally {
      connection.closeSync();
    }
  }

  async getVariantOrthologSupport(
    variantKey: string,
    limit: number,
    offset: number,
    filters: { geneId?: string; strategy?: string },
  ): Promise<{ items: OrthologSupport[]; total: number }> {
    if (!this.hasOrthologSupport()) {
      throw new TypeError("Exact ortholog support is not available in this release");
    }
    const location = this.variantLocation(variantKey);
    const relation = this.tableRelation(
      "ortholog_support",
      location.chromosome,
      [location.tileId],
    );
    const clauses = ["variant_key = $variantKey"];
    const filterValues: QueryValues = { variantKey };
    if (filters.geneId !== undefined) {
      clauses.push("gene_id = $geneId");
      filterValues.geneId = filters.geneId;
    }
    if (filters.strategy !== undefined) {
      clauses.push("strategy = $strategy");
      filterValues.strategy = filters.strategy;
    }
    const listValues = { ...filterValues, limit, offset };
    const where = clauses.join(" AND ");
    const connection = await this.instance.connect();
    try {
      const totalRows = await readRows(
        connection,
        `SELECT count(*) AS total FROM ${relation} WHERE ${where}`,
        filterValues,
      );
      const rows = await readRows(
        connection,
        `
        SELECT
          variant_key,
          gene_id,
          strategy,
          ortholog_gene_id,
          tax_id,
          taxname,
          support_row_count::INTEGER AS support_row_count
        FROM ${relation}
        WHERE ${where}
        ORDER BY
          try_cast(gene_id AS UBIGINT),
          gene_id,
          strategy,
          taxname NULLS LAST,
          ortholog_gene_id
        LIMIT $limit OFFSET $offset
        `,
        listValues,
      );
      return {
        items: rows.map(orthologSupportFromRow),
        total: integerValue(totalRows[0], "total"),
      };
    } finally {
      connection.closeSync();
    }
  }

  variantLocation(variantKey: string): VariantLocation {
    const match = VARIANT_KEY_PATTERN.exec(variantKey);
    if (match === null) {
      throw new TypeError("Variant must use chrom:position:REF>ALT format");
    }
    const chromosome = match[1];
    const position1 = Number(match[2]);
    const ref = match[3];
    const alt = match[4];
    if (
      chromosome === undefined ||
      ref === undefined ||
      alt === undefined ||
      (ref === "" && alt === "") ||
      !Number.isSafeInteger(position1) ||
      position1 < 1
    ) {
      throw new TypeError("Variant contains an invalid genomic position");
    }
    return {
      chromosome,
      tileId: Math.floor((position1 - 1) / this.release.manifest.builder.tile_size_bp),
    };
  }

  private requireEvidence(): void {
    if (!this.hasEvidence()) {
      throw new TypeError("Evidence is not available in this release");
    }
  }

  private async geneShardId(geneId: string): Promise<string | undefined> {
    if (this.partitionFiles === null) return undefined;
    const connection = await this.instance.connect();
    try {
      const rows = await readRows(
        connection,
        `SELECT shard_id FROM ${this.relations.genes} WHERE gene_id = $geneId`,
        { geneId },
      );
      const value = rows[0]?.shard_id;
      if (typeof value !== "string" || value.length === 0) {
        throw new TypeError(`No shard mapping for gene ${geneId}`);
      }
      return value;
    } finally {
      connection.closeSync();
    }
  }

  private tableRelation(
    table: PartitionedTable,
    chromosome?: string,
    tiles?: number[],
    shardId?: string,
  ): string {
    if (this.partitionFiles === null) {
      const relation = {
        variants: this.relations.variants,
        gene_variants: this.relations.geneVariants,
        annotations: this.relations.annotations,
        strategy_evidence: this.relations.strategyEvidence,
        ortholog_support: this.relations.orthologSupport,
      }[table];
      if (relation === null) throw new TypeError(`${table} is not available`);
      return relation;
    }
    if (chromosome === undefined || tiles === undefined) {
      const files = this.partitionFiles.byTable.get(table);
      if (files === undefined) throw new TypeError(`${table} is not available`);
      return parquetRelation(files);
    }
    const files = tiles.flatMap((tile) => {
      const location = `${table}\0${chromosome}\0${tile}`;
      const key = shardId === undefined ? location : `${location}\0${shardId}`;
      const index = shardId === undefined
        ? this.partitionFiles?.byLocation
        : this.partitionFiles?.byShardLocation;
      return index?.get(key) ?? [];
    });
    if (files.length === 0) throw new TypeError(`No ${table} partition matches the query`);
    return parquetRelation(files);
  }

  private exampleRelation(table: PartitionedTable): string {
    if (this.partitionFiles === null) return this.tableRelation(table);
    const file = this.partitionFiles.byTable.get(table)?.[0];
    if (file === undefined) throw new TypeError(`${table} is not available`);
    return parquetRelation([file]);
  }
}

async function loadPartitionFiles(
  instance: DuckDBInstance,
  catalog: string,
  databaseRoot: string,
): Promise<PartitionIndex> {
  const connection = await instance.connect();
  try {
    const rows = await readRows(
      connection,
      `SELECT table_name, chromosome, tile_id::INTEGER AS tile_id, shard_id, relative_path
       FROM read_parquet(${sqlString(catalog)})`,
    );
    const index: PartitionIndex = {
      byTable: new Map(),
      byLocation: new Map(),
      byShardLocation: new Map(),
    };
    for (const row of rows) {
      const table = partitionedTable(row);
      const chromosome = stringValue(row, "chromosome");
      const tileId = integerValue(row, "tile_id");
      const shardId = stringValue(row, "shard_id");
      const relative = stringValue(row, "relative_path");
      const resolved = path.resolve(databaseRoot, relative);
      if (resolved !== databaseRoot && !resolved.startsWith(`${databaseRoot}${path.sep}`)) {
        throw new TypeError(`Partition path escapes database root: ${relative}`);
      }
      appendIndex(index.byTable, table, resolved);
      const location = `${table}\0${chromosome}\0${tileId}`;
      appendIndex(index.byLocation, location, resolved);
      appendIndex(index.byShardLocation, `${location}\0${shardId}`, resolved);
    }
    return index;
  } finally {
    connection.closeSync();
  }
}

function partitionedTable(row: Record<string, unknown>): PartitionedTable {
  const value = stringValue(row, "table_name");
  if (![
    "variants",
    "gene_variants",
    "annotations",
    "strategy_evidence",
    "ortholog_support",
  ].includes(value)) {
    throw new TypeError(`Unknown partitioned table: ${value}`);
  }
  return value as PartitionedTable;
}

function appendIndex<K>(index: Map<K, string[]>, key: K, value: string): void {
  const values = index.get(key);
  if (values === undefined) {
    index.set(key, [value]);
  } else {
    values.push(value);
  }
}

function tileRange(start1: number, end1: number, tileSizeBp: number): number[] {
  const first = Math.floor((start1 - 1) / tileSizeBp);
  const last = Math.floor((end1 - 1) / tileSizeBp);
  return Array.from({ length: last - first + 1 }, (_, index) => first + index);
}

export function parseVariantQuery(
  query: string,
  tileSizeBp: number,
): ParsedVariantQuery | null {
  const exact = /^(?:chr)?([^:\s]+):(\d+):([^>\s]*)>([^\s]*)$/i.exec(query);
  const locus = /^(?:chr)?([^:\s]+):(\d+)$/i.exec(query);
  const fields = /^(?:chr)?([^\s,]+)[\s,]+(\d+)[\s,]+([^\s,]+)[\s,]+([^\s,]+)$/i.exec(
    query,
  );
  const match = exact ?? fields ?? locus;
  if (match === null) {
    if (/^(?:chr)?(?:\d{1,2}|X|Y|MT|M):/i.test(query)) {
      throw new TypeError(
        "Variant query must use chrom:position[:REF>ALT] or CHROM POS REF ALT fields",
      );
    }
    return null;
  }

  const chromosome = normalizeChromosome(match[1]);
  const position1 = Number(match[2]);
  if (!Number.isSafeInteger(position1) || position1 < 1) {
    throw new TypeError("Variant query contains an invalid genomic position");
  }
  const ref = match[3]?.toUpperCase() ?? null;
  const alt = match[4]?.toUpperCase() ?? null;
  if (ref === "" && alt === "") {
    throw new TypeError("Variant query must contain REF or ALT");
  }
  return {
    chromosome,
    position1,
    ref,
    alt,
    tileId: Math.floor((position1 - 1) / tileSizeBp),
  };
}

function normalizeChromosome(value: string | undefined): string {
  if (value === undefined || value.length === 0) {
    throw new TypeError("Variant query contains an invalid chromosome");
  }
  const normalized = value.toUpperCase();
  if (/^\d+$/.test(normalized)) {
    return String(Number(normalized));
  }
  return normalized === "M" ? "MT" : normalized;
}

type QueryValues = Record<string, string | number>;

interface QueryConnection {
  runAndReadAll(
    sql: string,
    values?: QueryValues,
  ): Promise<{ getRowObjectsJson(): Record<string, unknown>[] }>;
}

async function readRows(
  connection: QueryConnection,
  sql: string,
  values?: QueryValues,
): Promise<Record<string, unknown>[]> {
  const reader = await connection.runAndReadAll(sql, values);
  return reader.getRowObjectsJson();
}

function geneSelect(alias?: string): string {
  const prefix = alias === undefined ? "" : `${alias}.`;
  return `
    ${prefix}gene_id,
    ${prefix}symbol,
    ${prefix}description,
    ${prefix}gene_type,
    ${prefix}chromosome,
    ${prefix}genomic_accession,
    ${prefix}start1::INTEGER AS start1,
    ${prefix}end1::INTEGER AS end1,
    ${prefix}orientation,
    ${prefix}sequence_length::INTEGER AS sequence_length,
    ${prefix}ensembl_gene_ids
  `;
}

function variantSelect(alias?: string): string {
  const prefix = alias === undefined ? "" : `${alias}.`;
  return `
    ${prefix}variant_key,
    ${prefix}chromosome,
    ${prefix}position1::INTEGER AS position1,
    ${prefix}ref,
    ${prefix}alt,
    ${prefix}event_type
  `;
}

function annotationSelect(): string {
  return `
    variant_key,
    gene_id,
    lookup_status,
    support_row_count::INTEGER AS support_row_count,
    support_ortholog_count::INTEGER AS support_ortholog_count,
    clinvar_sig,
    clinvar_review_stars::INTEGER AS clinvar_review_stars,
    clinvar_id,
    clinvar_scv_count::INTEGER AS clinvar_scv_count,
    clinvar_hgvs,
    clinvar_disease,
    gnomad_af,
    gnomad_af_source,
    gnomad_csq
  `;
}

function strategySelect(alias?: string): string {
  const prefix = alias === undefined ? "" : `${alias}.`;
  return `
    ${prefix}variant_key,
    ${prefix}gene_id,
    ${prefix}strategy,
    ${prefix}alt_support_row_count::INTEGER AS alt_support_row_count,
    ${prefix}alt_support_ortholog_count::INTEGER AS alt_support_ortholog_count,
    ${prefix}site_aligned_ortholog_count::INTEGER AS site_aligned_ortholog_count
  `;
}

function geneFromRow(row: Record<string, unknown>): Gene {
  return {
    geneId: stringValue(row, "gene_id"),
    symbol: nullableString(row, "symbol"),
    description: nullableString(row, "description"),
    geneType: nullableString(row, "gene_type"),
    chromosome: stringValue(row, "chromosome"),
    genomicAccession: nullableString(row, "genomic_accession"),
    start1: integerValue(row, "start1"),
    end1: integerValue(row, "end1"),
    orientation: nullableString(row, "orientation"),
    sequenceLength: integerValue(row, "sequence_length"),
    ensemblGeneIds: nullableString(row, "ensembl_gene_ids"),
  };
}

function variantFromRow(row: Record<string, unknown>): Variant {
  const ref = alleleValue(row, "ref");
  const alt = alleleValue(row, "alt");
  if (ref === "" && alt === "") {
    throw new TypeError("DuckDB returned a variant without REF or ALT");
  }
  return {
    variantKey: stringValue(row, "variant_key"),
    chromosome: stringValue(row, "chromosome"),
    position1: integerValue(row, "position1"),
    ref,
    alt,
    eventType: stringValue(row, "event_type"),
  };
}

function evidenceFromRows(
  annotations: Record<string, unknown>[],
  strategies: Record<string, unknown>[],
): VariantContextEvidence[] {
  const strategiesByContext = new Map<string, StrategyEvidence[]>();
  for (const row of strategies) {
    const key = contextKey(row);
    const values = strategiesByContext.get(key) ?? [];
    values.push({
      strategy: stringValue(row, "strategy"),
      altSupportRowCount: integerValue(row, "alt_support_row_count"),
      altSupportOrthologCount: integerValue(row, "alt_support_ortholog_count"),
      siteAlignedOrthologCount: nullableInteger(row, "site_aligned_ortholog_count"),
    });
    strategiesByContext.set(key, values);
  }
  return annotations.map((row) => ({
    variantKey: stringValue(row, "variant_key"),
    geneId: stringValue(row, "gene_id"),
    annotation: {
      lookupStatus: stringValue(row, "lookup_status"),
      supportRowCount: integerValue(row, "support_row_count"),
      supportOrthologCount: integerValue(row, "support_ortholog_count"),
      clinvarSignificance: nullableString(row, "clinvar_sig"),
      clinvarReviewStars: nullableInteger(row, "clinvar_review_stars"),
      clinvarId: nullableString(row, "clinvar_id"),
      clinvarScvCount: nullableInteger(row, "clinvar_scv_count"),
      clinvarHgvs: nullableString(row, "clinvar_hgvs"),
      clinvarDisease: nullableString(row, "clinvar_disease"),
      gnomadAf: nullableNumber(row, "gnomad_af"),
      gnomadAfSource: nullableString(row, "gnomad_af_source"),
      gnomadConsequence: nullableString(row, "gnomad_csq"),
    },
    strategies: strategiesByContext.get(contextKey(row)) ?? [],
  }));
}

function orthologSupportFromRow(row: Record<string, unknown>): OrthologSupport {
  return {
    variantKey: stringValue(row, "variant_key"),
    geneId: stringValue(row, "gene_id"),
    strategy: stringValue(row, "strategy"),
    orthologGeneId: stringValue(row, "ortholog_gene_id"),
    taxId: nullableString(row, "tax_id"),
    taxname: nullableString(row, "taxname"),
    supportRowCount: integerValue(row, "support_row_count"),
  };
}

function contextKey(row: Record<string, unknown>): string {
  return `${stringValue(row, "variant_key")}\0${stringValue(row, "gene_id")}`;
}

function parquetRelation(files: string[]): string {
  const paths = files.map(sqlString).join(", ");
  return `read_parquet([${paths}], hive_partitioning = false)`;
}

function optionalParquetRelation(files: string[] | undefined): string | null {
  return files === undefined ? null : parquetRelation(files);
}

function sqlString(value: string): string {
  return `'${value.replaceAll("'", "''")}'`;
}

function escapeLike(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
}

function stringValue(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError(`DuckDB returned an invalid ${key}`);
  }
  return value;
}

function alleleValue(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== "string") {
    throw new TypeError(`DuckDB returned an invalid ${key}`);
  }
  return value;
}

function nullableString(
  row: Record<string, unknown>,
  key: string,
): string | null {
  const value = row[key];
  if (value === null) {
    return null;
  }
  if (typeof value !== "string") {
    throw new TypeError(`DuckDB returned an invalid ${key}`);
  }
  return value || null;
}

function integerValue(row: Record<string, unknown> | undefined, key: string): number {
  const value = row?.[key];
  const number =
    typeof value === "string" && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof number !== "number" || !Number.isSafeInteger(number)) {
    throw new TypeError(`DuckDB returned an invalid ${key}`);
  }
  return number;
}

function nullableInteger(
  row: Record<string, unknown>,
  key: string,
): number | null {
  return row[key] === null ? null : integerValue(row, key);
}

function nullableNumber(row: Record<string, unknown>, key: string): number | null {
  const value = row[key];
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError(`DuckDB returned an invalid ${key}`);
  }
  return value;
}
