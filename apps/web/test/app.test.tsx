import type {
  ExploreResponse,
  Gene,
  GeneDetailResponse,
  GeneEvidenceResponse,
  ReleaseSummary,
  SearchResponse,
  VariantDetailResponse,
  VariantEvidenceResponse,
  VariantOrthologSupportResponse,
} from "@gaph-browser/contracts/api";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { App } from "../src/App";

const gene: Gene = {
  geneId: "672",
  symbol: "BRCA1",
  description: "BRCA1 DNA repair associated",
  geneType: "PROTEIN_CODING",
  chromosome: "17",
  genomicAccession: "NC_000017.11",
  start1: 43_044_295,
  end1: 43_170_245,
  orientation: "minus",
  sequenceLength: 125_951,
  ensemblGeneIds: "ENSG00000012048",
};

const variant = {
  variantKey: "17:43071077:G:A",
  chromosome: "17",
  position1: 43_071_077,
  ref: "G",
  alt: "A",
  eventType: "SNV",
};

const release: ReleaseSummary = {
  releaseId: "panel20-local-demo",
  createdAt: "2026-08-01T12:00:00Z",
  sourceRunId: "slurm-panel20",
  assembly: { accession: "GCF_000001405.40", name: "GRCh38.p14" },
  strategies: ["minimap2_asm20", "nucmer"],
  counts: {
    inputGenes: 20,
    targetGenes: 20,
    alignmentGenes: 20,
    variantContexts: 699_143,
  },
  quality: [],
  capabilities: { genes: true, variants: true },
};

describe("GAPH Browser", () => {
  beforeEach(() => {
    window.history.pushState({}, "", "/");
  });

  it("shows release examples and opens database statistics", async () => {
    mockApi();
    const user = userEvent.setup();

    render(<App />);

    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: "Explore genes and normalized variants",
      }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Open gene BRCA1" }),
    ).toHaveAttribute("href", "/genes/672");
    expect(
      screen.getByRole("link", { name: `Open variant ${variant.variantKey}` }),
    ).toHaveAttribute(
      "href",
      `/variants/${encodeURIComponent(variant.variantKey)}`,
    );

    await user.click(screen.getByRole("link", { name: "Stats" }));
    expect(
      await screen.findByRole("heading", { level: 1, name: "Statistics" }),
    ).toBeInTheDocument();
    expect(screen.getByText("699,143")).toBeInTheDocument();
  });

  it("searches genes and opens a gene with variants", async () => {
    mockApi();
    window.history.pushState({}, "", "/?q=BRCA1");
    const user = userEvent.setup();

    render(<App />);

    const resultLink = await screen.findByRole("link", { name: "BRCA1" });
    expect(screen.getByText("699,143 contexts")).toBeInTheDocument();
    await user.click(resultLink);

    expect(
      await screen.findByRole("heading", { level: 1, name: "BRCA1" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("img", { name: "BRCA1 locus with 1 visible variants" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: `Open variant ${variant.variantKey}` }),
    ).toBeInTheDocument();
    expect(screen.getByText("Pathogenic")).toBeInTheDocument();
    expect(screen.getByText("minimap2_asm20")).toBeInTheDocument();
  });

  it("opens a variant and links back to its gene context", async () => {
    mockApi();
    window.history.pushState(
      {},
      "",
      `/variants/${encodeURIComponent(variant.variantKey)}`,
    );

    render(<App />);

    expect(
      await screen.findByRole("heading", {
        level: 1,
        name: variant.variantKey,
      }),
    ).toBeInTheDocument();
    const geneLinks = screen.getAllByRole("link", { name: "BRCA1" });
    expect(geneLinks).toHaveLength(2);
    for (const link of geneLinks) {
      expect(link).toHaveAttribute("href", "/genes/672");
    }
    expect(screen.getByText("Hereditary breast cancer")).toBeInTheDocument();
    expect(screen.getByRole("cell", { name: "5" })).toBeInTheDocument();
    expect(screen.getByText("Mus musculus")).toBeInTheDocument();
    expect(screen.getByText("Rattus norvegicus")).toBeInTheDocument();
  });

  it("searches a normalized variant from the global search", async () => {
    mockApi();
    window.history.pushState({}, "", `/?q=${encodeURIComponent(variant.variantKey)}`);

    render(<App />);

    expect(
      await screen.findByRole("link", { name: variant.variantKey }),
    ).toHaveAttribute(
      "href",
      `/variants/${encodeURIComponent(variant.variantKey)}`,
    );
    expect(screen.getByText("1 matches")).toBeInTheDocument();
  });
});

function mockApi(): void {
  const explore: ExploreResponse = { genes: [gene], variants: [variant] };
  const geneSearch: SearchResponse = {
    kind: "gene",
    genes: [gene],
    variants: [],
    total: 1,
  };
  const variantSearch: SearchResponse = {
    kind: "variant",
    genes: [],
    variants: [variant],
    total: 1,
  };
  const geneDetail: GeneDetailResponse = {
    gene,
    variants: [variant],
    pagination: { total: 1, limit: 50, offset: 0 },
  };
  const variantDetail: VariantDetailResponse = { variant, genes: [gene] };
  const evidence = {
    variantKey: variant.variantKey,
    geneId: gene.geneId,
    annotation: {
      lookupStatus: "ok",
      supportRowCount: 3,
      supportOrthologCount: 2,
      clinvarSignificance: "Pathogenic",
      clinvarReviewStars: 2,
      clinvarId: "12345",
      clinvarScvCount: 4,
      clinvarHgvs: "NM_007294.4:c.1G>A",
      clinvarDisease: "Hereditary breast cancer",
      gnomadAf: 0.00025,
      gnomadAfSource: "joint",
      gnomadConsequence: "missense_variant",
    },
    strategies: [
      {
        strategy: "minimap2_asm20",
        altSupportRowCount: 3,
        altSupportOrthologCount: 2,
        siteAlignedOrthologCount: 5,
      },
    ],
  };
  const geneEvidence: GeneEvidenceResponse = { items: [evidence] };
  const variantEvidence: VariantEvidenceResponse = { items: [evidence] };
  const orthologSupport: VariantOrthologSupportResponse = {
    items: [
      {
        variantKey: variant.variantKey,
        geneId: gene.geneId,
        strategy: "minimap2_asm20",
        orthologGeneId: "101",
        taxId: "10090",
        taxname: "Mus musculus",
        supportRowCount: 2,
      },
      {
        variantKey: variant.variantKey,
        geneId: gene.geneId,
        strategy: "minimap2_asm20",
        orthologGeneId: "102",
        taxId: "10116",
        taxname: "Rattus norvegicus",
        supportRowCount: 1,
      },
    ],
    pagination: { total: 2, limit: 100, offset: 0 },
  };

  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string | URL | Request) => {
      const path = typeof input === "string" ? input : input.toString();
      if (path === "/api/v1/release") return jsonResponse(release);
      if (path === "/api/v1/explore") return jsonResponse(explore);
      if (path.startsWith("/api/v1/search?q=")) {
        return jsonResponse(path.includes("43071077") ? variantSearch : geneSearch);
      }
      if (path.includes("/genes/672/evidence")) return jsonResponse(geneEvidence);
      if (path.includes("/variants/") && path.endsWith("/evidence")) {
        return jsonResponse(variantEvidence);
      }
      if (path.includes("/variants/") && path.includes("/ortholog-support?")) {
        return jsonResponse(orthologSupport);
      }
      if (path.startsWith("/api/v1/genes/672")) return jsonResponse(geneDetail);
      if (path.startsWith("/api/v1/variants/")) return jsonResponse(variantDetail);
      return jsonResponse({ error: { code: "not_found", message: path } }, 404);
    }),
  );
}

function jsonResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}
