import type { ReleaseSummary } from "@gaph-browser/contracts/api";
import { Database, Dna, TriangleAlert } from "lucide-react";
import {
  BrowserRouter,
  Link,
  NavLink,
  Outlet,
  Route,
  Routes,
} from "react-router-dom";

import { SearchForm } from "./components/SearchForm";
import { formatInteger } from "./format";
import { useApi } from "./hooks/useApi";
import { GenePage } from "./pages/GenePage";
import { AboutPage, ContactPage, HelpPage } from "./pages/InfoPages";
import { SearchPage } from "./pages/SearchPage";
import { StatsPage } from "./pages/StatsPage";
import { VariantPage } from "./pages/VariantPage";

export function App(): React.JSX.Element {
  return (
    <BrowserRouter>
      <Routes>
        <Route element={<AppShell />}>
          <Route index element={<SearchPage />} />
          <Route element={<GenePage />} path="genes/:geneId" />
          <Route element={<VariantPage />} path="variants/:variantKey" />
          <Route element={<StatsPage />} path="stats" />
          <Route element={<AboutPage />} path="about" />
          <Route element={<HelpPage />} path="help" />
          <Route element={<ContactPage />} path="contact" />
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
          <nav aria-label="Primary navigation" className="primary-nav">
            <NavItem label="Browse" to="/" />
            <NavItem label="Stats" to="/stats" />
            <NavItem label="About" to="/about" />
            <NavItem label="Help" to="/help" />
            <NavItem label="Contact" to="/contact" />
          </nav>
          <SearchForm />
        </div>
      </header>
      <ReleaseStrip release={release} />
      <main className="page-content">
        <Outlet context={release} />
      </main>
    </div>
  );
}

function NavItem({ label, to }: { label: string; to: string }): React.JSX.Element {
  return (
    <NavLink
      className={({ isActive }) =>
        isActive ? "primary-nav-link is-active" : "primary-nav-link"
      }
      end={to === "/"}
      to={to}
    >
      {label}
    </NavLink>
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
