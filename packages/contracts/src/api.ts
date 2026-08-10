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
  sourceRunIds?: string[];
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

export interface StrategyEvidence {
  strategy: string;
  altSupportRowCount: number;
  altSupportOrthologCount: number;
  siteAlignedOrthologCount: number | null;
}

export interface OrthologSupport {
  variantKey: string;
  geneId: string;
  strategy: string;
  orthologGeneId: string;
  taxId: string | null;
  taxname: string | null;
  supportRowCount: number;
}

export interface VariantAnnotation {
  lookupStatus: string;
  supportRowCount: number;
  supportOrthologCount: number;
  clinvarSignificance: string | null;
  clinvarReviewStars: number | null;
  clinvarId: string | null;
  clinvarScvCount: number | null;
  clinvarHgvs: string | null;
  clinvarDisease: string | null;
  gnomadAf: number | null;
  gnomadAfSource: string | null;
  gnomadConsequence: string | null;
}

export interface VariantContextEvidence {
  variantKey: string;
  geneId: string;
  annotation: VariantAnnotation;
  strategies: StrategyEvidence[];
}

export interface GeneEvidenceResponse {
  items: VariantContextEvidence[];
}

export interface VariantEvidenceResponse {
  items: VariantContextEvidence[];
}

export interface VariantOrthologSupportResponse {
  items: OrthologSupport[];
  pagination: {
    total: number;
    limit: number;
    offset: number;
  };
}

export interface GeneSearchResponse {
  items: Gene[];
  total: number;
}

export interface SearchResponse {
  kind: "gene" | "variant";
  genes: Gene[];
  variants: Variant[];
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
