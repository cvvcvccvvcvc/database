import type { VariantDetailResponse } from "@gaph-browser/contracts/api";
import { ArrowLeft, ArrowRight, ArrowUpRight } from "lucide-react";
import { Link, useParams } from "react-router-dom";

import { ErrorState, LoadingState } from "../components/RequestState";
import { formatLocus } from "../format";
import { useApi } from "../hooks/useApi";

export function VariantPage(): React.JSX.Element {
  const { variantKey = "" } = useParams();
  const state = useApi<VariantDetailResponse>(
    variantKey === ""
      ? null
      : `/api/v1/variants/${encodeURIComponent(variantKey)}`,
  );

  if (state.status === "loading" || state.status === "idle") {
    return <LoadingState label="Loading variant" />;
  }
  if (state.status === "error") {
    return <ErrorState error={state.error} />;
  }

  const { variant, genes } = state.data;
  return (
    <article>
      <Link className="back-link" to={genes[0] ? `/genes/${genes[0].geneId}` : "/"}>
        <ArrowLeft aria-hidden="true" size={17} />
        {genes[0]?.symbol ?? "Gene search"}
      </Link>
      <header className="entity-heading variant-heading">
        <div>
          <p className="section-kicker">Normalized GRCh38 variant</p>
          <h1 className="variant-title">{variant.variantKey}</h1>
        </div>
        <span className={`event-type event-${eventClass(variant.eventType)}`}>
          <i aria-hidden="true" />
          {variant.eventType}
        </span>
      </header>

      <section aria-label="Alleles" className="allele-band">
        <div>
          <span>REF</span>
          <strong className="allele-ref mono">{variant.ref}</strong>
        </div>
        <div className="allele-arrow" aria-hidden="true">
          <ArrowRight size={24} />
        </div>
        <div>
          <span>ALT</span>
          <strong className="allele-alt mono">{variant.alt}</strong>
        </div>
        <div className="variant-locus">
          <span>Locus</span>
          <strong className="mono">
            {formatLocus(variant.chromosome, variant.position1)}
          </strong>
        </div>
      </section>

      <section aria-labelledby="genes-title" className="table-section">
        <div className="section-heading-row">
          <div>
            <p className="section-kicker">Target contexts</p>
            <h2 id="genes-title">Genes</h2>
          </div>
          <strong>{genes.length}</strong>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Gene</th>
                <th>Entrez ID</th>
                <th>Locus</th>
                <th>Description</th>
                <th aria-label="Open gene" />
              </tr>
            </thead>
            <tbody>
              {genes.map((gene) => (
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
      </section>
    </article>
  );
}

function eventClass(value: string): string {
  const normalized = value.toLowerCase();
  if (normalized === "snv") return "snv";
  if (normalized === "ins" || normalized === "insertion") return "ins";
  if (normalized === "del" || normalized === "deletion") return "del";
  return "other";
}
