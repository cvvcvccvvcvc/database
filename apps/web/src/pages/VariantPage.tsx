import type {
  VariantDetailResponse,
  VariantEvidenceResponse,
} from "@gaph-browser/contracts/api";
import { ArrowLeft, ArrowRight, ArrowUpRight } from "lucide-react";
import { Link, useParams } from "react-router-dom";

import { ErrorState, LoadingState } from "../components/RequestState";
import {
  ClinVarSummary,
  GnomadSummary,
  StrategyEvidenceTable,
} from "../components/Evidence";
import { formatInteger, formatLocus } from "../format";
import { useApi } from "../hooks/useApi";

export function VariantPage(): React.JSX.Element {
  const { variantKey = "" } = useParams();
  const state = useApi<VariantDetailResponse>(
    variantKey === ""
      ? null
      : `/api/v1/variants/${encodeURIComponent(variantKey)}`,
  );
  const evidenceState = useApi<VariantEvidenceResponse>(
    variantKey === ""
      ? null
      : `/api/v1/variants/${encodeURIComponent(variantKey)}/evidence`,
  );

  if (state.status === "loading" || state.status === "idle") {
    return <LoadingState label="Loading variant" />;
  }
  if (state.status === "error") {
    return <ErrorState error={state.error} />;
  }

  const { variant, genes } = state.data;
  const evidenceByGene = new Map(
    evidenceState.status === "success"
      ? (evidenceState.data.items ?? []).map((item) => [item.geneId, item])
      : [],
  );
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

      {genes.map((gene) => {
        const evidence = evidenceByGene.get(gene.geneId);
        if (evidence === undefined) return null;
        return (
          <section className="evidence-section" key={gene.geneId}>
            <div className="section-heading-row">
              <div>
                <p className="section-kicker">Evidence in target context</p>
                <h2>{gene.symbol ?? gene.geneId}</h2>
              </div>
              <strong>
                {formatInteger(evidence.annotation.supportOrthologCount)} orthologs
              </strong>
            </div>
            <dl className="metadata-grid evidence-metadata">
              <Metadata
                label="ClinVar"
                value={<ClinVarSummary annotation={evidence.annotation} />}
              />
              <Metadata
                label="ClinVar disease"
                value={evidence.annotation.clinvarDisease ?? "Not found"}
              />
              <Metadata
                label="ClinVar HGVS"
                value={evidence.annotation.clinvarHgvs ?? "Not found"}
                mono
              />
              <Metadata
                label="gnomAD AF"
                value={<GnomadSummary annotation={evidence.annotation} />}
                mono
              />
              <Metadata
                label="gnomAD consequence"
                value={evidence.annotation.gnomadConsequence ?? "Not found"}
              />
              <Metadata label="Lookup status" value={evidence.annotation.lookupStatus} />
            </dl>
            <StrategyEvidenceTable strategies={evidence.strategies} />
          </section>
        );
      })}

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

function Metadata({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: React.ReactNode;
  mono?: boolean;
}): React.JSX.Element {
  return (
    <div>
      <dt>{label}</dt>
      <dd className={mono ? "mono" : undefined}>{value}</dd>
    </div>
  );
}

function eventClass(value: string): string {
  const normalized = value.toLowerCase();
  if (normalized === "snv") return "snv";
  if (normalized === "ins" || normalized === "insertion") return "ins";
  if (normalized === "del" || normalized === "deletion") return "del";
  return "other";
}
