import { useEffect, useState } from "react";
import { Link } from "react-router-dom";
import type { PosterAdmin } from "../../shared/types";
import { AuthPrompt } from "../components/AuthPrompt";
import { EmptyState } from "../components/EmptyState";
import { ErrorNotice } from "../components/ErrorNotice";
import { PageLoading } from "../components/Loading";
import { StatusBadge } from "../components/StatusBadge";
import { api } from "../lib/api";
import { formatDate } from "../lib/format";
import { useSession } from "../lib/session";
import { usePageTitle } from "../lib/usePageTitle";

export function SubmissionsPage() {
  usePageTitle("My submissions — Hack Club Posters");
  const { status, isSignedIn } = useSession();
  const [submissions, setSubmissions] = useState<PosterAdmin[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);

  useEffect(() => {
    if (!isSignedIn) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);

    api
      .mySubmissions()
      .then((response) => {
        if (!cancelled) setSubmissions(response.submissions);
      })
      .catch(() => {
        if (!cancelled) setError("Your submissions could not load. Please try again.");
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });

    return () => {
      cancelled = true;
    };
  }, [isSignedIn, reloadKey]);

  if (status === "loading" || (isSignedIn && loading)) {
    return (
      <div className="container narrow-page">
        <PageLoading label="Loading your submissions" />
      </div>
    );
  }

  if (!isSignedIn) {
    return (
      <div className="container narrow-page">
        <AuthPrompt title="Sign in to see your submissions">
          <p>
            Your submissions and their review status are tied to your Hack Club
            account.
          </p>
        </AuthPrompt>
      </div>
    );
  }

  return (
    <div className="container narrow-page">
      <header className="page-head page-head-row">
        <div>
          <h1 className="page-title">My submissions</h1>
          <p className="page-subtitle">
            Pending posters are waiting for an administrator. Approved posters
            are in the public gallery.
          </p>
        </div>
        <Link className="button button-small" to="/upload">
          Upload a poster
        </Link>
      </header>

      {error ? (
        <ErrorNotice message={error} onRetry={() => setReloadKey((key) => key + 1)} />
      ) : null}

      {!error && submissions.length === 0 ? (
        <EmptyState
          title="No submissions yet"
          action={
            <Link className="button" to="/upload">
              Upload your first poster
            </Link>
          }
        >
          Posters you upload will show here with their review status.
        </EmptyState>
      ) : null}

      {submissions.length > 0 ? (
        <ul className="submission-list">
          {submissions.map((poster) => (
            <li key={poster.id} className="submission">
              {poster.status === "approved" ? (
                <Link className="submission-thumb" to={`/posters/${poster.id}`}>
                  <img
                    src={poster.cdnUrl}
                    alt={poster.altText || poster.title}
                    loading="lazy"
                    decoding="async"
                  />
                </Link>
              ) : (
                <div className="submission-thumb">
                  <img
                    src={poster.cdnUrl}
                    alt={poster.altText || poster.title}
                    loading="lazy"
                    decoding="async"
                  />
                </div>
              )}

              <div className="submission-body">
                <div className="submission-heading">
                  <h2>
                    {poster.status === "approved" ? (
                      <Link to={`/posters/${poster.id}`}>{poster.title}</Link>
                    ) : (
                      poster.title
                    )}
                  </h2>
                  <StatusBadge status={poster.status} />
                </div>
                <p className="submission-meta">
                  Uploaded {formatDate(poster.createdAt)}
                  {poster.tags.length > 0
                    ? ` · ${poster.tags.map((tag) => tag.name).join(", ")}`
                    : ""}
                </p>

                {poster.status === "pending" ? (
                  <p className="submission-note">
                    Waiting for an administrator to review this poster.
                  </p>
                ) : null}

                {poster.status === "rejected" && poster.rejectionReason ? (
                  <div className="rejection">
                    <p className="rejection-label">Reason from the reviewer</p>
                    <p>{poster.rejectionReason}</p>
                  </div>
                ) : null}

                {poster.status === "approved" ? (
                  <p className="submission-note">
                    Published in the gallery.{" "}
                    <Link to={`/posters/${poster.id}`}>View poster</Link>
                  </p>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}
