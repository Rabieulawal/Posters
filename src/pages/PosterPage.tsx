import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import type { PosterSummary } from "../../shared/types";
import { EmptyState } from "../components/EmptyState";
import { ErrorNotice } from "../components/ErrorNotice";
import { PageLoading } from "../components/Loading";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import { usePageTitle } from "../lib/usePageTitle";

export function PosterPage() {
  const { id } = useParams<{ id: string }>();
  const [poster, setPoster] = useState<PosterSummary | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  usePageTitle(
    poster ? `${poster.title} — Hack Club Posters` : "Poster — Hack Club Posters",
  );

  useEffect(() => {
    if (!id) return;
    let cancelled = false;
    setLoading(true);
    setError(null);
    setNotFound(false);

    api
      .poster(id)
      .then((response) => {
        if (!cancelled) setPoster(response.poster);
      })
      .catch((requestError: unknown) => {
        if (cancelled) return;
        const status =
          requestError && typeof requestError === "object" && "status" in requestError
            ? Number(requestError.status)
            : 0;
        if (status === 404) setNotFound(true);
        else setError("This poster could not load. Please try again.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [id, reloadKey]);

  if (loading) {
    return (
      <div className="container detail-page">
        <PageLoading label="Loading poster" />
      </div>
    );
  }

  if (notFound) {
    return (
      <div className="container detail-page">
        <EmptyState
          title="Poster not found"
          action={
            <Link className="button" to="/">
              Browse all posters
            </Link>
          }
        >
          This poster may not exist, or it is not published.
        </EmptyState>
      </div>
    );
  }

  if (error || !poster) {
    return (
      <div className="container detail-page">
        <ErrorNotice
          message={error ?? "This poster could not load."}
          onRetry={() => setReloadKey((key) => key + 1)}
        />
      </div>
    );
  }

  return (
    <article className="container detail-page">
      <Link className="back-link" to="/">
        <span aria-hidden="true">←</span> All posters
      </Link>

      <div className="detail-layout">
        <div className="detail-art">
          <img src={poster.cdnUrl} alt={poster.altText || poster.title} decoding="async" />
        </div>

        <div className="detail-info">
          <p className="eyebrow">Hack Club poster</p>
          <h1 className="detail-title">{poster.title}</h1>
          <p className="detail-creator">
            by <span>{poster.creator.displayName}</span>
          </p>

          {poster.tags.length > 0 ? (
            <div className="detail-tags" aria-label="Tags">
              {poster.tags.map((tag) => (
                <Link
                  key={tag.id}
                  to={`/?tag=${encodeURIComponent(tag.slug)}`}
                  className="chip chip-small"
                >
                  {tag.name}
                </Link>
              ))}
            </div>
          ) : null}

          {poster.description ? (
            <p className="detail-description">{poster.description}</p>
          ) : null}

          <div className="detail-actions">
            <a
              className="button"
              href={`/api/posters/${encodeURIComponent(poster.id)}/download`}
              download
            >
              Download poster
            </a>
          </div>
          <p className="detail-note">
            Added {formatDate(poster.createdAt)}. Downloads the original file.
          </p>
        </div>
      </div>
    </article>
  );
}
