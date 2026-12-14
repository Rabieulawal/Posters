import { Link } from "react-router-dom";
import type { PosterSummary } from "../../shared/types";

export function PosterCard({ poster }: { poster: PosterSummary }) {
  const firstTag = poster.tags[0];
  const ratio =
    poster.width && poster.height ? `${poster.width} / ${poster.height}` : undefined;

  return (
    <Link className="poster-card" to={`/posters/${poster.id}`}>
      <span
        className={`poster-frame${ratio ? "" : " poster-frame-unknown"}`}
        style={ratio ? { aspectRatio: ratio } : undefined}
      >
        <img
          src={poster.cdnUrl}
          alt={poster.altText || poster.title}
          loading="lazy"
          decoding="async"
        />
      </span>
      <span className="poster-meta">
        <span className="poster-title">{poster.title}</span>
        <span className="poster-creator">{poster.creator.displayName}</span>
        {firstTag ? <span className="poster-tag">{firstTag.name}</span> : null}
      </span>
    </Link>
  );
}
