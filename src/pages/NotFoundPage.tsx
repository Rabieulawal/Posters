import { Link } from "react-router-dom";
import { EmptyState } from "../components/EmptyState";
import { usePageTitle } from "../lib/usePageTitle";

export function NotFoundPage() {
  usePageTitle("Page not found — Hack Club Posters");
  return (
    <div className="container narrow-page">
      <EmptyState
        title="Page not found"
        action={
          <Link className="button" to="/">
            Browse all posters
          </Link>
        }
      >
        That page does not exist.
      </EmptyState>
    </div>
  );
}
