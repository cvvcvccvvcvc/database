import { ChevronLeft, ChevronRight } from "lucide-react";
import { Link } from "react-router-dom";

interface PaginationProps {
  basePath: string;
  limit: number;
  offset: number;
  total: number;
}

export function Pagination({
  basePath,
  limit,
  offset,
  total,
}: PaginationProps): React.JSX.Element {
  const page = Math.floor(offset / limit) + 1;
  const pages = Math.max(1, Math.ceil(total / limit));
  const previous = Math.max(0, offset - limit);
  const next = offset + limit;

  return (
    <nav aria-label="Variant pages" className="pagination">
      {offset > 0 ? (
        <Link
          aria-label="Previous variant page"
          className="icon-button"
          title="Previous page"
          to={`${basePath}?limit=${limit}&offset=${previous}`}
        >
          <ChevronLeft aria-hidden="true" size={19} />
        </Link>
      ) : (
        <span aria-hidden="true" className="icon-button is-disabled">
          <ChevronLeft size={19} />
        </span>
      )}
      <span>
        Page {page} of {pages}
      </span>
      {next < total ? (
        <Link
          aria-label="Next variant page"
          className="icon-button"
          title="Next page"
          to={`${basePath}?limit=${limit}&offset=${next}`}
        >
          <ChevronRight aria-hidden="true" size={19} />
        </Link>
      ) : (
        <span aria-hidden="true" className="icon-button is-disabled">
          <ChevronRight size={19} />
        </span>
      )}
    </nav>
  );
}
