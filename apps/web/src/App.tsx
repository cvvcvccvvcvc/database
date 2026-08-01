import type { ReleaseSummary } from "@gaph-browser/contracts/api";
import { Database, Dna, TriangleAlert } from "lucide-react";
import {
  BrowserRouter,
  Link,
  Outlet,
  Route,
  Routes,
} from "react-router-dom";

import { SearchForm } from "./components/SearchForm";
import { formatInteger } from "./format";
import { useApi } from "./hooks/useApi";
import { GenePage } from "./pages/GenePage";
import { SearchPage } from "./pages/SearchPage";
import { VariantPage } from "./pages/VariantPage";

export function App(): React.JSX.Element {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<SearchPage />} />
          <Route element={<GenePage />} path="genes/:geneId" />
          <Route element={<VariantPage />} path="variants/:variantKey" />
          <Route element={<NotFoundPage />} path="*" />
        </Route>
      </Routes>
    </BrowserRouter>
  );
}

function AppShell(): React.JSX.Element {
  const release = useApi<ReleaseSummary>("/api/v1/release");

  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="header-inner">
          <Link aria-label="GAPH Browser home" className="brand" to="/">
            <span className="brand-mark">
              <Dna aria-hidden="true" size={24} strokeWidth={1.7} />
            </span>
            <span>GAPH Browser</span>
          </Link>
          <SearchForm />
        </div>
      </header>
      <ReleaseStrip release={release} />
      <main className="page-content">
        <Outlet />
      </main>
    </div>
  );
}

function ReleaseStrip({
  release,
}: {
  release: ReturnType<typeof useApi<ReleaseSummary>>;
}): React.JSX.Element {
  if (release.status === "success") {
    const data = release.data;
    return (
      <div className="release-strip">
        <div className="release-inner">
          <span className="release-name">
            <Database aria-hidden="true" size={15} />
            {data.releaseId}
          </span>
          <span>{data.assembly.name ?? data.assembly.accession ?? "GRCh38"}</span>
          <span>{formatInteger(data.counts.targetGenes)} genes</span>
          <span>{formatInteger(data.counts.variantContexts)} contexts</span>
          <span>
            {data.strategies.length}{" "}
            {data.strategies.length === 1 ? "strategy" : "strategies"}
          </span>
          {data.quality.length > 0 && (
            <span className="release-warning">
              <TriangleAlert aria-hidden="true" size={15} />
              {data.quality.length} QC warnings
            </span>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className="release-strip">
      <div className="release-inner">
        {release.status === "error" ? (
          <span className="release-warning">
            <TriangleAlert aria-hidden="true" size={15} />
            Release unavailable
          </span>
        ) : (
          <span>Loading release metadata</span>
        )}
      </div>
    </div>
  );
}

function NotFoundPage(): React.JSX.Element {
  return (
    <section className="empty-state">
      <h1>Page not found</h1>
      <Link className="text-link" to="/">
        Return to gene search
      </Link>
    </section>
  );
}
