import type { ReleaseSummary } from "@gaph-browser/contracts/api";
import { CheckCircle2, TriangleAlert } from "lucide-react";
import { useOutletContext } from "react-router-dom";

import { ErrorState, LoadingState } from "../components/RequestState";
import { formatInteger } from "../format";
import type { ApiState } from "../hooks/useApi";

export function StatsPage(): React.JSX.Element {
  const release = useOutletContext<ApiState<ReleaseSummary>>();

  if (release.status === "loading" || release.status === "idle") {
    return <LoadingState label="Loading release statistics" />;
  }
  if (release.status === "error") {
    return <ErrorState error={release.error} />;
  }

  return <ReleaseStats release={release.data} />;
}

function ReleaseStats({ release }: { release: ReleaseSummary }): React.JSX.Element {
  const metrics = [
    ["Input genes", release.counts.inputGenes],
    ["Target genes", release.counts.targetGenes],
    ["Aligned genes", release.counts.alignmentGenes],
    ["Variant contexts", release.counts.variantContexts],
  ] as const;

  return (
    <article className="information-page">
      <header className="information-heading">
        <p className="section-kicker">Database release</p>
        <h1>Statistics</h1>
        <p>{release.releaseId}</p>
      </header>

      <section aria-label="Release counts" className="metric-grid">
        {metrics.map(([label, value]) => (
          <div className="metric" key={label}>
            <span>{label}</span>
            <strong>{formatInteger(value)}</strong>
          </div>
        ))}
      </section>

      <div className="stats-columns">
        <section aria-labelledby="release-details-title" className="detail-section">
          <h2 id="release-details-title">Release</h2>
          <dl className="detail-list">
            <Detail
              label={release.sourceRunIds === undefined ? "Source run" : "Source runs"}
              value={(release.sourceRunIds ?? [release.sourceRunId]).join(", ")}
            />
            <Detail
              label="Assembly"
              value={release.assembly.name ?? release.assembly.accession ?? "Unknown"}
            />
            <Detail label="Created" value={formatDate(release.createdAt)} />
          </dl>
        </section>

        <section aria-labelledby="strategies-title" className="detail-section">
          <h2 id="strategies-title">Strategies</h2>
          <ul className="strategy-list">
            {release.strategies.map((strategy) => (
              <li className="mono" key={strategy}>{strategy}</li>
            ))}
          </ul>
        </section>
      </div>

      <section aria-labelledby="quality-title" className="quality-section">
        <h2 id="quality-title">Release quality</h2>
        {release.quality.length === 0 ? (
          <p className="quality-ok">
            <CheckCircle2 aria-hidden="true" size={19} />
            No manifest warnings
          </p>
        ) : (
          <ul className="quality-warning-list">
            {release.quality.map((warning) => (
              <li key={warning.code}>
                <TriangleAlert aria-hidden="true" size={18} />
                {warning.message}
              </li>
            ))}
          </ul>
        )}
      </section>
    </article>
  );
}

function Detail({ label, value }: { label: string; value: string }): React.JSX.Element {
  return (
    <div>
      <dt>{label}</dt>
      <dd>{value}</dd>
    </div>
  );
}

function formatDate(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? value
    : new Intl.DateTimeFormat("en", { dateStyle: "medium" }).format(date);
}
