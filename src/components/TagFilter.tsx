import { Link } from "react-router-dom";
import type { TagWithCount } from "../../shared/types";

interface TagFilterProps {
  tags: TagWithCount[];
  activeSlug: string | null;
}

export function TagFilter({ tags, activeSlug }: TagFilterProps) {
  return (
    <nav className="tag-filter" aria-label="Filter posters by tag">
      <Link
        to="/"
        className={`chip${activeSlug === null ? " is-active" : ""}`}
        aria-current={activeSlug === null ? "page" : undefined}
      >
        All posters
      </Link>
      {tags.map((tag) => (
        <Link
          key={tag.id}
          to={`/?tag=${encodeURIComponent(tag.slug)}`}
          className={`chip${activeSlug === tag.slug ? " is-active" : ""}`}
          aria-current={activeSlug === tag.slug ? "page" : undefined}
        >
          {tag.name}
        </Link>
      ))}
    </nav>
  );
}
