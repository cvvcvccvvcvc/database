interface InformationSection {
  title: string;
  paragraphs: string[];
}

export function AboutPage(): React.JSX.Element {
  return (
    <InformationPage
      kicker="Project"
      title="About GAPH Browser"
      intro={
        "A browsable release of gene-level comparative genomics evidence " +
        "produced by GAPH."
      }
      sections={[
        {
          title: "Evidence",
          paragraphs: [
            "GAPH aligns selected non-human ortholog sequences to fixed human " +
              "target loci and normalizes the resulting sequence differences " +
              "as GRCh38 variants.",
            "A reported variant is comparative evidence, not a clinical classification.",
          ],
        },
        {
          title: "Release model",
          paragraphs: [
            "Every browser release is built from one completed pipeline run " +
              "and published as an immutable, validated dataset.",
          ],
        },
      ]}
    />
  );
}

export function HelpPage(): React.JSX.Element {
  return (
    <InformationPage
      kicker="Reference"
      title="Help"
      intro="Identifiers and coordinate conventions used throughout the browser."
      sections={[
        {
          title: "Genes",
          paragraphs: [
            "Search accepts an HGNC gene symbol, an Entrez Gene ID, or text " +
              "from the NCBI gene description.",
          ],
        },
        {
          title: "Variants",
          paragraphs: [
            "Variant keys use chrom:position:REF>ALT on the GRCh38 target " +
              "assembly. Coordinates are 1-based.",
            "Search accepts a full variant key, CHROM POS REF ALT fields such as " +
              "17 43050000 A G, or a locus such as 17:43050000.",
          ],
        },
        {
          title: "Missing data",
          paragraphs: [
            "Missing strategy or annotation evidence is not interpreted as " +
              "reference support or absence of a variant.",
          ],
        },
      ]}
    />
  );
}

export function ContactPage(): React.JSX.Element {
  return (
    <InformationPage
      kicker="Project"
      title="Contact"
      intro={
        "Scientific and technical contact details will be published with the " +
        "first public release."
      }
      sections={[
        {
          title: "Data issues",
          paragraphs: [
            "When reporting a release issue, include the release ID, gene or " +
              "variant identifier, and the affected page.",
          ],
        },
      ]}
    />
  );
}

function InformationPage({
  kicker,
  title,
  intro,
  sections,
}: {
  kicker: string;
  title: string;
  intro: string;
  sections: InformationSection[];
}): React.JSX.Element {
  return (
    <article className="information-page">
      <header className="information-heading">
        <p className="section-kicker">{kicker}</p>
        <h1>{title}</h1>
        <p>{intro}</p>
      </header>
      <div className="information-sections">
        {sections.map((section) => (
          <section key={section.title}>
            <h2>{section.title}</h2>
            {section.paragraphs.map((paragraph) => (
              <p key={paragraph}>{paragraph}</p>
            ))}
          </section>
        ))}
      </div>
    </article>
  );
}
