import type { GeneSearchResponse } from "@gaph-browser/contracts/api";
import { ArrowUpRight, Search } from "lucide-react";
import { Link, useSearchParams } from "react-router-dom";

import { ErrorState, LoadingState } from "../components/RequestState";
import { formatInteger, formatLocus } from "../format";
import { useApi } from "../hooks/useApi";

export function SearchPage(): React.JSX.Element {
  const [searchParams] = useSearchParams();
  const query = (searchParams.get("q") ?? "").trim();
  const state = useApi<GeneSearchResponse>(
    query === "" ? null : `/api/v1/genes?q=${encodeURIComponent(query)}&limit=50`,
  );

  if (query === "") {
    return (
      <section className="search-empty">
        <Search aria-hidden="true" size={34} strokeWidth={1.5} />
        <h1>Gene search</h1>
        <p>Symbol, Entrez Gene ID, or gene description</p>
      </section>
    );
  }

  return (
    <section>
      <header className="page-heading compact-heading">
        <p className="section-kicker">Gene search</p>
        <h1>
          Results for <span>"{query}"</span>
        </h1>
      </header>
      {state.status === "loading" && <LoadingState label="Searching genes" />}
      {state.status === "error" && <ErrorState error={state.error} />}
      {state.status === "success" && (
        <SearchResults query={query} result={state.data} />
      )}
    </section>
  );
}

function SearchResults({
  query,
  result,
}: {
  query: string;
  result: GeneSearchResponse;
}): React.JSX.Element {
  if (result.items.length === 0) {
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
        {result.total > result.items.length && (
          <span>Showing first {result.items.length}</span>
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
            {result.items.map((gene) => (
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

function formatGeneType(geneType: string | null): string {
  return geneType === null
    ? "-"
    : geneType.toLowerCase().replaceAll("_", " ");
}
