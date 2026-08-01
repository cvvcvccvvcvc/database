export interface AssemblySummary {
  accession: string | null;
  name: string | null;
}

export interface ScientificCounts {
  inputGenes: number | null;
  targetGenes: number | null;
  alignmentGenes: number | null;
  variantContexts: number | null;
}

export interface QualityWarning {
  code: string;
  message: string;
}

export interface ReleaseSummary {
  releaseId: string;
  createdAt: string;
  sourceRunId: string;
  assembly: AssemblySummary;
  strategies: string[];
  counts: ScientificCounts;
  quality: QualityWarning[];
  capabilities: Record<string, boolean>;
}

export interface Gene {
  geneId: string;
  symbol: string | null;
  description: string | null;
  geneType: string | null;
  chromosome: string;
  genomicAccession: string | null;
  start1: number;
  end1: number;
  orientation: string | null;
  sequenceLength: number;
  ensemblGeneIds: string | null;
}

export interface Variant {
  variantKey: string;
  chromosome: string;
  position1: number;
  ref: string;
  alt: string;
  eventType: string;
}

export interface GeneSearchResponse {
  items: Gene[];
  total: number;
}

export interface ExploreResponse {
  genes: Gene[];
  variants: Variant[];
}

export interface GeneDetailResponse {
  gene: Gene;
  variants: Variant[];
  pagination: {
    total: number;
    limit: number;
    offset: number;
  };
}

export interface VariantDetailResponse {
  variant: Variant;
  genes: Gene[];
}

export interface ErrorResponse {
  error: {
    code: string;
    message: string;
  };
}
