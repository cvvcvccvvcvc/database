import type {
  ExploreResponse,
  Gene,
  SearchResponse,
  Variant,
} from "@gaph-browser/contracts/api";
import { ArrowUpRight } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";

import { ErrorState, LoadingState } from "../components/RequestState";
import { formatInteger, formatLocus } from "../format";
import { useApi } from "../hooks/useApi";

export function SearchPage(): React.JSX.Element {
  const [searchParams] = useSearchParams();
  const query = (searchParams.get("q") ?? "").trim();
  const state = useApi<SearchResponse>(
    query === "" ? null : `/api/v1/search?q=${encodeURIComponent(query)}&limit=50`,
  );

  if (query === "") {
    return <ExploreHome />;
  }

  return (
    <section>
      <header className="page-heading compact-heading">
        <p className="section-kicker">Database search</p>
        <h1>
          Results for <span>"{query}"</span>
        </h1>
      </header>
      {state.status === "loading" && <LoadingState label="Searching database" />}
      {state.status === "error" && <ErrorState error={state.error} />}
      {state.status === "success" && (
        state.data.kind === "gene" ? (
          <GeneSearchResults query={query} result={state.data} />
        ) : (
          <VariantSearchResults query={query} result={state.data} />
        )
      )}
    </section>
  );
}

function ExploreHome(): React.JSX.Element {
  const state = useApi<ExploreResponse>("/api/v1/explore");

  return (
    <div className="home-page">
      <header className="home-heading">
        <p className="section-kicker">Current GAPH release</p>
        <h1>Explore genes and normalized variants</h1>
        <p>
          Comparative ortholog evidence on the GRCh38 target assembly.
        </p>
      </header>

      {state.status === "loading" && <LoadingState label="Loading examples" />}
      {state.status === "error" && <ErrorState error={state.error} />}
      {state.status === "success" && (
        <>
          <GeneExamples genes={state.data.genes} />
          <VariantExamples variants={state.data.variants} />
        </>
      )}
    </div>
  );
}

function GeneExamples({ genes }: { genes: Gene[] }): React.JSX.Element {
  return (
    <section aria-labelledby="example-genes-title" className="example-section">
      <div className="section-heading-row">
        <div>
          <p className="section-kicker">Release examples</p>
          <h2 id="example-genes-title">Genes</h2>
        </div>
        <span>{genes.length} shown</span>
      </div>
      <div className="gene-example-grid">
        {genes.map((gene) => (
          <Link
            aria-label={`Open gene ${gene.symbol ?? gene.geneId}`}
            className="gene-example"
            key={gene.geneId}
            to={`/genes/${gene.geneId}`}
          >
            <div className="gene-example-title">
              <strong>{gene.symbol ?? gene.geneId}</strong>
              <ArrowUpRight aria-hidden="true" size={18} />
            </div>
            <p>{gene.description ?? "No description"}</p>
            <div className="gene-example-meta">
              <span className="mono">Entrez {gene.geneId}</span>
              <span className="mono">
                {formatLocus(gene.chromosome, gene.start1, gene.end1)}
              </span>
            </div>
          </Link>
        ))}
      </div>
    </section>
  );
}

function VariantExamples({ variants }: { variants: Variant[] }): React.JSX.Element {
  return (
    <section aria-labelledby="example-variants-title" className="example-section">
      <div className="section-heading-row">
        <div>
          <p className="section-kicker">Normalized alleles</p>
          <h2 id="example-variants-title">Variants</h2>
        </div>
        <span>{variants.length} shown</span>
      </div>
      <div className="variant-example-list">
        {variants.map((variant) => (
          <Link
            aria-label={`Open variant ${variant.variantKey}`}
            className="variant-example"
            key={variant.variantKey}
            to={`/variants/${encodeURIComponent(variant.variantKey)}`}
          >
            <span className="mono">{variant.variantKey}</span>
            <span className="event-type">
              {variant.eventType}
            </span>
            <ArrowUpRight aria-hidden="true" size={17} />
          </Link>
        ))}
      </div>
    </section>
  );
}

function GeneSearchResults({
  query,
  result,
}: {
  query: string;
  result: SearchResponse;
}): React.JSX.Element {
  if (result.genes.length === 0) {
    return (
      <div className="empty-state compact-empty">
        <h2>No genes found</h2>
        <p>"{query}"</p>
      </div>
    );
  }

  return (
    <div className="table-section">
      <div className="table-toolbar">
        <strong>{formatInteger(result.total)} matches</strong>
        {result.total > result.genes.length && (
          <span>Showing first {result.genes.length}</span>
        )}
      </div>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Gene</th>
              <th>Entrez ID</th>
              <th>Locus</th>
              <th>Type</th>
              <th>Description</th>
              <th aria-label="Open gene" />
            </tr>
          </thead>
          <tbody>
            {result.genes.map((gene) => (
              <tr key={gene.geneId}>
                <td>
                  <Link className="primary-link" to={`/genes/${gene.geneId}`}>
                    {gene.symbol ?? gene.geneId}
                  </Link>
                </td>
                <td className="mono">{gene.geneId}</td>
                <td className="mono">
                  {formatLocus(gene.chromosome, gene.start1, gene.end1)}
                </td>
                <td>{formatGeneType(gene.geneType)}</td>
                <td className="description-cell">{gene.description ?? "-"}</td>
                <td>
                  <Link
                    aria-label={`Open ${gene.symbol ?? gene.geneId}`}
                    className="row-action"
                    title="Open gene"
                    to={`/genes/${gene.geneId}`}
                  >
                    <ArrowUpRight aria-hidden="true" size={17} />
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function VariantSearchResults({
  query,
  result,
}: {
  query: string;
  result: SearchResponse;
}): React.JSX.Element {
  if (result.variants.length === 0) {
    return (
      <div className="empty-state compact-empty">
        <h2>No variants found</h2>
        <p className="mono">{query}</p>
      </div>
    );
  }

  return (
    <div className="table-section">
      <div className="table-toolbar">
        <strong>{formatInteger(result.total)} matches</strong>
        {result.total > result.variants.length && (
          <span>Showing first {result.variants.length}</span>
        )}
      </div>
      <div className="table-scroll">
        <table>
          <thead>
            <tr>
              <th>Variant</th>
              <th>Locus</th>
              <th>REF</th>
              <th>ALT</th>
              <th>Event</th>
              <th aria-label="Open variant" />
            </tr>
          </thead>
          <tbody>
            {result.variants.map((variant) => (
              <tr key={variant.variantKey}>
                <td className="mono variant-key-cell">
                  <Link
                    className="primary-link"
                    to={`/variants/${encodeURIComponent(variant.variantKey)}`}
                  >
                    {variant.variantKey}
                  </Link>
                </td>
                <td className="mono">
                  {formatLocus(variant.chromosome, variant.position1)}
                </td>
                <td className="allele-ref mono">{variant.ref}</td>
                <td className="allele-alt mono">{variant.alt}</td>
                <td>{variant.eventType}</td>
                <td>
                  <Link
                    aria-label={`Open variant ${variant.variantKey}`}
                    className="row-action"
                    title="Open variant"
                    to={`/variants/${encodeURIComponent(variant.variantKey)}`}
                  >
                    <ArrowUpRight aria-hidden="true" size={17} />
                  </Link>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function formatGeneType(geneType: string | null): string {
  return geneType === null
    ? "-"
    : geneType.toLowerCase().replaceAll("_", " ");
}
