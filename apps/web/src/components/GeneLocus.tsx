import type { Gene, Variant } from "@gaph-browser/contracts/api";

import { formatCoordinate } from "../format";

interface GeneLocusProps {
  gene: Gene;
  variants: Variant[];
}

const TRACK_START = 54;
const TRACK_END = 946;

export function GeneLocus({ gene, variants }: GeneLocusProps): React.JSX.Element {
  const span = Math.max(1, gene.end1 - gene.start1);
  const markers = variants.map((variant) => ({
    ...variant,
    x:
      TRACK_START +
      Math.max(0, Math.min(1, (variant.position1 - gene.start1) / span)) *
        (TRACK_END - TRACK_START),
  }));

  return (
    <section aria-labelledby="locus-title" className="locus-section">
      <div className="section-heading-row">
        <div>
          <p className="section-kicker">GRCh38 target interval</p>
          <h2 id="locus-title">Locus</h2>
        </div>
        <div className="locus-legend" aria-label="Variant type legend">
          <LegendItem className="marker-snv" label="SNV" />
          <LegendItem className="marker-ins" label="Insertion" />
          <LegendItem className="marker-del" label="Deletion" />
          <LegendItem className="marker-other" label="Other" />
        </div>
      </div>
      <div className="locus-plot">
        <svg
          aria-label={
            `${gene.symbol ?? gene.geneId} locus with ` +
            `${variants.length} visible variants`
          }
          preserveAspectRatio="none"
          role="img"
          viewBox="0 0 1000 128"
        >
          <line className="locus-axis" x1={TRACK_START} x2={TRACK_END} y1="67" y2="67" />
          <rect
            className="gene-body"
            height="16"
            width={TRACK_END - TRACK_START}
            x={TRACK_START}
            y="59"
          />
          {markers.map((marker, index) => (
            <line
              className={markerClass(marker.eventType)}
              key={`${marker.variantKey}-${index}`}
              x1={marker.x}
              x2={marker.x}
              y1="31"
              y2="92"
            />
          ))}
        </svg>
        <div className="locus-labels">
          <span>{formatCoordinate(gene.start1)}</span>
          <span>Visible page: {variants.length}</span>
          <span>{formatCoordinate(gene.end1)}</span>
        </div>
      </div>
    </section>
  );
}

function LegendItem({
  className,
  label,
}: {
  className: string;
  label: string;
}): React.JSX.Element {
  return (
    <span>
      <i aria-hidden="true" className={className} />
      {label}
    </span>
  );
}

function markerClass(eventType: string): string {
  switch (eventType.toLowerCase()) {
    case "snv":
      return "variant-marker marker-snv";
    case "ins":
    case "insertion":
      return "variant-marker marker-ins";
    case "del":
    case "deletion":
      return "variant-marker marker-del";
    default:
      return "variant-marker marker-other";
  }
}
