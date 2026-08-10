import type {
  OrthologSupport,
  StrategyEvidence,
  VariantAnnotation,
} from "@gaph-browser/contracts/api";

import { formatInteger } from "../format";

export function StrategyNames({
  strategies,
}: {
  strategies: StrategyEvidence[];
}): React.JSX.Element {
  if (strategies.length === 0) return <span className="muted">None</span>;
  return (
    <span className="strategy-list">
      {strategies.map((item) => item.strategy).join(", ")}
    </span>
  );
}

export function OrthologSupportTable({
  items,
  geneSymbols,
}: {
  items: OrthologSupport[];
  geneSymbols: Record<string, string>;
}): React.JSX.Element {
  if (items.length === 0) {
    return <div className="empty-table">No exact ortholog support</div>;
  }
  return (
    <div className="table-scroll evidence-table">
      <table>
        <thead>
          <tr>
            <th>Target gene</th>
            <th>Strategy</th>
            <th>Ortholog / species</th>
            <th>Taxon</th>
            <th>Tax ID</th>
            <th>Support rows</th>
          </tr>
        </thead>
        <tbody>
          {items.map((item) => (
            <tr
              key={`${item.geneId}:${item.strategy}:${item.orthologGeneId}`}
            >
              <td>
                {geneSymbols[item.geneId] ?? item.geneId}
                <small className="mono">{item.geneId}</small>
              </td>
              <td>{item.strategy}</td>
              <td className="mono">{item.orthologGeneId}</td>
              <td>{item.taxname ?? "-"}</td>
              <td className="mono">{item.taxId ?? "-"}</td>
              <td>{formatInteger(item.supportRowCount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function ClinVarSummary({
  annotation,
}: {
  annotation: VariantAnnotation;
}): React.JSX.Element {
  if (annotation.clinvarSignificance === null) {
    return <span className="muted">Not found</span>;
  }
  const review =
    annotation.clinvarReviewStars === null
      ? null
      : `${annotation.clinvarReviewStars} stars`;
  return (
    <span>
      {annotation.clinvarSignificance}
      {review === null ? null : <small>{review}</small>}
    </span>
  );
}

export function GnomadSummary({
  annotation,
}: {
  annotation: VariantAnnotation;
}): React.JSX.Element {
  if (annotation.gnomadAf === null) {
    return <span className="muted">Not found</span>;
  }
  return (
    <span>
      {formatFrequency(annotation.gnomadAf)}
      {annotation.gnomadAfSource === null ? null : (
        <small>{annotation.gnomadAfSource}</small>
      )}
    </span>
  );
}

export function StrategyEvidenceTable({
  strategies,
}: {
  strategies: StrategyEvidence[];
}): React.JSX.Element {
  if (strategies.length === 0) {
    return <div className="empty-table">No positive strategy support</div>;
  }
  return (
    <div className="table-scroll evidence-table">
      <table>
        <thead>
          <tr>
            <th>Strategy</th>
            <th>Supporting orthologs</th>
            <th>Support rows</th>
            <th>Aligned orthologs</th>
          </tr>
        </thead>
        <tbody>
          {strategies.map((item) => (
            <tr key={item.strategy}>
              <td>{item.strategy}</td>
              <td>{formatInteger(item.altSupportOrthologCount)}</td>
              <td>{formatInteger(item.altSupportRowCount)}</td>
              <td>{formatInteger(item.siteAlignedOrthologCount)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function formatFrequency(value: number): string {
  if (value === 0) return "0";
  if (value < 0.0001) return value.toExponential(2);
  return value.toPrecision(3);
}
