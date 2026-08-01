import { DuckDBInstance } from "@duckdb/node-api";
import type {
  ExploreResponse,
  Gene,
  GeneSearchResponse,
  StrategyEvidence,
  Variant,
  VariantContextEvidence,
} from "@gaph-browser/contracts/api";

import type { LoadedRelease } from "./release.js";

const VARIANT_KEY_PATTERN = /^([^:]+):([1-9][0-9]*):([^>]+)>(.+)$/;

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
      variants: string;
      geneVariants: string;
      annotations: string | null;
      strategyEvidence: string | null;
    },
  ) {}

  static async open(release: LoadedRelease): Promise<ReleaseRepository> {
    const instance = await DuckDBInstance.create(":memory:", {
      threads: "4",
      memory_limit: "1GB",
    });
    return new ReleaseRepository(instance, release, {
      genes: parquetRelation(release.files.genes),
      variants: parquetRelation(release.files.variants),
      geneVariants: parquetRelation(release.files.gene_variants),
      annotations: optionalParquetRelation(release.files.annotations),
      strategyEvidence: optionalParquetRelation(release.files.strategy_evidence),
    });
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
        SELECT ${variantSelect()}
        FROM ${this.relations.variants}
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
        SELECT count(*) AS total
        FROM ${this.relations.variants}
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
        SELECT ${variantSelect()}
        FROM ${this.relations.variants}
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
        FROM ${this.relations.geneVariants}
        WHERE gene_id = $geneId AND chromosome = $chromosome
        `,
        filterValues,
      );
      const rows = await readRows(
        connection,
        `
        SELECT ${variantSelect("variant")}
        FROM ${this.relations.geneVariants} AS context
        JOIN ${this.relations.variants} AS variant USING (variant_key)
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
    const connection = await this.instance.connect();
    try {
      const rows = await readRows(
        connection,
        `
        SELECT ${variantSelect()}
        FROM ${this.relations.variants}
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
    const connection = await this.instance.connect();
    try {
      const rows = await readRows(
        connection,
        `
        SELECT ${geneSelect("gene")}
        FROM ${this.relations.geneVariants} AS context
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
    return (
      this.relations.annotations !== null &&
      this.relations.strategyEvidence !== null
    );
  }

  async getGeneEvidence(
    gene: Gene,
    limit: number,
    offset: number,
  ): Promise<VariantContextEvidence[]> {
    const relations = this.evidenceRelations();
    const values = {
      geneId: gene.geneId,
      chromosome: gene.chromosome,
      limit,
      offset,
    };
    const selected = `
      SELECT annotation.*
      FROM ${relations.annotations} AS annotation
      JOIN ${this.relations.variants} AS variant USING (variant_key)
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
        FROM ${relations.strategyEvidence} AS evidence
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
    const relations = this.evidenceRelations();
    const location = this.variantLocation(variantKey);
    const values = { variantKey, ...location };
    const connection = await this.instance.connect();
    try {
      const annotations = await readRows(
        connection,
        `
        SELECT ${annotationSelect()}
        FROM ${relations.annotations}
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
        FROM ${relations.strategyEvidence}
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

  variantLocation(variantKey: string): VariantLocation {
    const match = VARIANT_KEY_PATTERN.exec(variantKey);
    if (match === null) {
      throw new TypeError("Variant must use chrom:position:REF>ALT format");
    }
    const chromosome = match[1];
    const position1 = Number(match[2]);
    if (
      chromosome === undefined ||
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

  private evidenceRelations(): { annotations: string; strategyEvidence: string } {
    if (
      this.relations.annotations === null ||
      this.relations.strategyEvidence === null
    ) {
      throw new TypeError("Evidence is not available in this release");
    }
    return {
      annotations: this.relations.annotations,
      strategyEvidence: this.relations.strategyEvidence,
    };
  }
}

export function parseVariantQuery(
  query: string,
  tileSizeBp: number,
): ParsedVariantQuery | null {
  const exact = /^(?:chr)?([^:\s]+):(\d+):([^>\s]+)>([^\s]+)$/i.exec(query);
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
  return {
    variantKey: stringValue(row, "variant_key"),
    chromosome: stringValue(row, "chromosome"),
    position1: integerValue(row, "position1"),
    ref: stringValue(row, "ref"),
    alt: stringValue(row, "alt"),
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
