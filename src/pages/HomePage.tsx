import { useCallback, useEffect, useState } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type { PosterSummary, TagWithCount } from "../../shared/types";
import { EmptyState } from "../components/EmptyState";
import { ErrorNotice } from "../components/ErrorNotice";
import { GallerySkeleton } from "../components/Loading";
import { PosterCard } from "../components/PosterCard";
import { TagFilter } from "../components/TagFilter";
import { api } from "../lib/api";
import { usePageTitle } from "../lib/usePageTitle";

const AUTH_ERROR_MESSAGES: Record<string, string> = {
  oauth_denied: "Hack Club sign-in was cancelled.",
  state_invalid: "That sign-in link expired or did not match this browser. Please try again.",
  oauth_invalid: "Hack Club sign-in did not complete. Please try again.",
  identity_invalid: "Hack Club could not verify your identity. Please try again.",
  auth_unavailable: "Hack Club sign-in is unavailable right now. Please try again later.",
  auth_not_configured: "Sign-in is not set up on this site yet.",
  auth_misconfigured: "Sign-in is not set up correctly on this site.",
};

export function HomePage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const activeTag = searchParams.get("tag");
  const authError = searchParams.get("auth_error");
  usePageTitle(
    activeTag ? "Tagged posters — Hack Club Posters" : "Hack Club Posters",
  );

  const [tags, setTags] = useState<TagWithCount[]>([]);
  const [posters, setPosters] = useState<PosterSummary[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    let cancelled = false;
    api
      .tags()
      .then((response) => {
        if (!cancelled) setTags(response.tags);
      })
      .catch(() => {
        if (!cancelled) setTags([]);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    setError(null);
    setPosters([]);
    setCursor(null);

    api
      .posters({ tag: activeTag, limit: 24 })
      .then((response) => {
        if (cancelled) return;
        setPosters(response.posters);
        setCursor(response.nextCursor);
      })
      .catch(() => {
        if (!cancelled) setError("The gallery could not load. Please try again.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [activeTag, reloadKey]);

  const loadMore = useCallback(async () => {
    if (!cursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const response = await api.posters({ tag: activeTag, cursor, limit: 24 });
      setPosters((current) => [...current, ...response.posters]);
      setCursor(response.nextCursor);
    } catch {
      setError("More posters could not load. Please try again.");
    } finally {
      setLoadingMore(false);
    }
  }, [activeTag, cursor, loadingMore]);

  const activeTagName = tags.find((tag) => tag.slug === activeTag)?.name;
  const dismissAuthError = () => {
    const next = new URLSearchParams(searchParams);
    next.delete("auth_error");
    setSearchParams(next, { replace: true });
  };

  return (
    <div className="home">
      <section className="container intro">
        <h1 className="display-title">Posters</h1>
        <p className="intro-line">
          A community archive of posters from Hack Club programs and events.
          Browse the collection, open a poster, and download the original.
        </p>
      </section>

      <div className="container">
        {authError ? (
          <div className="notice notice-error" role="alert">
            <span>
              {AUTH_ERROR_MESSAGES[authError] ??
                "Sign-in did not complete. Please try again."}
            </span>
            <button type="button" className="button button-small button-quiet" onClick={dismissAuthError}>
              Dismiss
            </button>
          </div>
        ) : null}

        <TagFilter tags={tags} activeSlug={activeTag} />

        <section aria-labelledby="gallery-heading" className="gallery-section">
          <h2 className="visually-hidden" id="gallery-heading">
            {activeTagName ? `Posters tagged ${activeTagName}` : "All posters"}
          </h2>

          {loading ? (
            <>
              <p className="visually-hidden" role="status" aria-live="polite">
                Loading posters…
              </p>
              <GallerySkeleton />
            </>
          ) : null}

          {!loading && error && posters.length === 0 ? (
            <ErrorNotice message={error} onRetry={() => setReloadKey((key) => key + 1)} />
          ) : null}

          {!loading && !error && posters.length === 0 ? (
            activeTag ? (
              <EmptyState
                title="No posters with this tag yet"
                action={
                  <Link className="button button-quiet" to="/">
                    Show all posters
                  </Link>
                }
              >
                {activeTagName
                  ? `Nothing has been published under ${activeTagName} yet.`
                  : "Nothing has been published under this tag yet."}
              </EmptyState>
            ) : (
              <EmptyState
                title="No posters yet"
                action={
                  <Link className="button" to="/upload">
                    Upload a poster
                  </Link>
                }
              >
                Approved posters will appear here. The archive is just getting started.
              </EmptyState>
            )
          ) : null}

          {posters.length > 0 ? (
            <div className="poster-grid">
              {posters.map((poster) => (
                <PosterCard key={poster.id} poster={poster} />
              ))}
            </div>
          ) : null}

          {error && posters.length > 0 ? (
            <ErrorNotice message={error} onRetry={() => void loadMore()} />
          ) : null}

          {cursor ? (
            <div className="gallery-more">
              <button
                type="button"
                className="button button-secondary"
                onClick={() => void loadMore()}
                disabled={loadingMore}
              >
                {loadingMore ? "Loading…" : "Load more posters"}
              </button>
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}
