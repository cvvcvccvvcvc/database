import type {
  GeneDetailResponse,
  GeneEvidenceResponse,
  Variant,
  VariantContextEvidence,
} from "@gaph-browser/contracts/api";
import { ArrowLeft, ArrowUpRight } from "lucide-react";
import { Link, useParams, useSearchParams } from "react-router-dom";

import { GeneLocus } from "../components/GeneLocus";
import {
  ClinVarSummary,
  GnomadSummary,
  StrategyNames,
} from "../components/Evidence";
import { Pagination } from "../components/Pagination";
import { ErrorState, LoadingState } from "../components/RequestState";
import { formatCoordinate, formatInteger, formatLocus } from "../format";
import { useApi } from "../hooks/useApi";

export function GenePage(): React.JSX.Element {
  const { geneId = "" } = useParams();
  const [searchParams] = useSearchParams();
  const limit = boundedInteger(searchParams.get("limit"), 50, 1, 200);
  const offset = boundedInteger(
    searchParams.get("offset"),
    0,
    0,
    10_000_000,
  );
  const path =
    geneId === ""
      ? null
      : `/api/v1/genes/${encodeURIComponent(geneId)}?limit=${limit}&offset=${offset}`;
  const state = useApi<GeneDetailResponse>(path);
  const evidenceState = useApi<GeneEvidenceResponse>(
    geneId === ""
      ? null
      : `/api/v1/genes/${encodeURIComponent(geneId)}/evidence?limit=${limit}&offset=${offset}`,
  );

  if (state.status === "loading" || state.status === "idle") {
    return <LoadingState label="Loading gene" />;
  }
  if (state.status === "error") {
    return <ErrorState error={state.error} />;
  }

  const { gene, variants, pagination } = state.data;
  return (
    <article>
      <Link className="back-link" to="/">
        <ArrowLeft aria-hidden="true" size={17} />
        Gene search
      </Link>
      <header className="entity-heading">
        <div>
          <p className="section-kicker">Gene</p>
          <h1>{gene.symbol ?? gene.geneId}</h1>
          <p className="entity-description">{gene.description ?? "No description"}</p>
        </div>
        <div className="entity-id">
          <span>Entrez Gene</span>
          <strong>{gene.geneId}</strong>
        </div>
      </header>

      <dl className="metadata-grid">
        <Metadata label="Locus" value={formatLocus(gene.chromosome, gene.start1, gene.end1)} mono />
        <Metadata label="Gene type" value={formatGeneType(gene.geneType)} />
        <Metadata label="Orientation" value={gene.orientation ?? "-"} />
        <Metadata label="Length" value={`${formatInteger(gene.sequenceLength)} bp`} />
        <Metadata
          label="Genomic accession"
          value={gene.genomicAccession ?? "-"}
          mono
        />
        <Metadata label="Ensembl" value={gene.ensemblGeneIds ?? "-"} mono />
      </dl>

      <GeneLocus gene={gene} variants={variants} />

      <section aria-labelledby="variants-title" className="table-section">
        <div className="section-heading-row variants-heading">
          <div>
            <p className="section-kicker">Normalized GRCh38 alleles</p>
            <h2 id="variants-title">Variants</h2>
          </div>
          <strong>{formatInteger(pagination.total)}</strong>
        </div>
        <VariantTable
          evidence={
            evidenceState.status === "success"
              ? (evidenceState.data.items ?? [])
              : []
          }
          variants={variants}
        />
        <Pagination
          basePath={`/genes/${gene.geneId}`}
          limit={pagination.limit}
          offset={pagination.offset}
          total={pagination.total}
        />
      </section>
    </article>
  );
}

function VariantTable({
  variants,
  evidence,
}: {
  variants: Variant[];
  evidence: VariantContextEvidence[];
}): React.JSX.Element {
  if (variants.length === 0) {
    return <div className="empty-table">No variants on this page</div>;
  }
  const evidenceByVariant = new Map(
    evidence.map((item) => [item.variantKey, item]),
  );
  return (
    <div className="table-scroll">
      <table>
        <thead>
          <tr>
            <th>Position</th>
            <th>REF</th>
            <th>ALT</th>
            <th>Event</th>
            <th>Strategies</th>
            <th>Orthologs</th>
            <th>ClinVar</th>
            <th>gnomAD AF</th>
            <th aria-label="Open variant" />
          </tr>
        </thead>
        <tbody>
          {variants.map((variant) => {
            const item = evidenceByVariant.get(variant.variantKey);
            return (
              <tr key={variant.variantKey}>
              <td className="mono">{formatCoordinate(variant.position1)}</td>
              <td className="allele-ref mono">{variant.ref}</td>
              <td className="allele-alt mono">{variant.alt}</td>
              <td>
                <EventType value={variant.eventType} />
              </td>
              <td>
                {item === undefined ? "-" : <StrategyNames strategies={item.strategies} />}
              </td>
              <td>
                {item === undefined
                  ? "-"
                  : formatInteger(item.annotation.supportOrthologCount)}
              </td>
              <td>
                {item === undefined ? "-" : <ClinVarSummary annotation={item.annotation} />}
              </td>
              <td className="mono">
                {item === undefined ? "-" : <GnomadSummary annotation={item.annotation} />}
              </td>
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
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function EventType({ value }: { value: string }): React.JSX.Element {
  return (
    <span className={`event-type event-${eventClass(value)}`}>
      <i aria-hidden="true" />
      {value}
    </span>
  );
}

function Metadata({
  label,
  value,
  mono = false,
}: {
  label: string;
  value: string;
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

function formatGeneType(geneType: string | null): string {
  return geneType === null
    ? "-"
    : geneType.toLowerCase().replaceAll("_", " ");
}

function boundedInteger(
  raw: string | null,
  fallback: number,
  minimum: number,
  maximum: number,
): number {
  if (raw === null || !/^\d+$/.test(raw)) return fallback;
  const value = Number(raw);
  return Number.isSafeInteger(value) && value >= minimum && value <= maximum
    ? value
    : fallback;
}
