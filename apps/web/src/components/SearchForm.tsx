import { Search } from "lucide-react";
import { type FormEvent, useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router-dom";

export function SearchForm(): React.JSX.Element {
  const location = useLocation();
  const navigate = useNavigate();
  const routeQuery =
    location.pathname === "/"
      ? new URLSearchParams(location.search).get("q") ?? ""
      : "";
  const [query, setQuery] = useState(routeQuery);

  useEffect(() => {
    setQuery(routeQuery);
  }, [routeQuery]);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    const normalized = query.trim();
    if (normalized !== "") {
      navigate(`/?q=${encodeURIComponent(normalized)}`);
    }
  }

  return (
    <form className="global-search" role="search" onSubmit={submit}>
      <Search aria-hidden="true" size={18} strokeWidth={1.8} />
      <input
        aria-label="Search genes"
        maxLength={100}
        onChange={(event) => setQuery(event.target.value)}
        placeholder="Gene symbol, Entrez ID, or description"
        type="search"
        value={query}
      />
      <button aria-label="Run gene search" title="Search" type="submit">
        <Search aria-hidden="true" size={18} />
      </button>
    </form>
  );
}
