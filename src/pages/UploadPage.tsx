import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link } from "react-router-dom";
import type { PosterAdmin } from "../../shared/types";
import { AuthPrompt } from "../components/AuthPrompt";
import { EmptyState } from "../components/EmptyState";
import { ErrorNotice } from "../components/ErrorNotice";
import { PageLoading } from "../components/Loading";
import { ApiError, api } from "../lib/api";
import { formatBytes } from "../lib/format";
import { useSession } from "../lib/session";
import { usePageTitle } from "../lib/usePageTitle";

const FALLBACK_LIMIT = 8 * 1024 * 1024;

export function UploadPage() {
  usePageTitle("Upload a poster — Hack Club Posters");
  const { status, isSignedIn, session } = useSession();
  const maxBytes = session?.uploadLimitBytes ?? FALLBACK_LIMIT;

  const [file, setFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [altText, setAltText] = useState("");
  const [rights, setRights] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<PosterAdmin | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    if (!file) {
      setPreviewUrl(null);
      return;
    }
    const url = URL.createObjectURL(file);
    setPreviewUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [file]);

  function chooseFile(next: File | null) {
    setError(null);
    if (!next) {
      setFile(null);
      return;
    }
    const extensionOk = /\.(jpe?g|png|webp)$/i.test(next.name);
    const typeOk = ["image/jpeg", "image/png", "image/webp"].includes(next.type);
    if (!extensionOk && !typeOk) {
      setError("Choose a JPEG, PNG or WebP image. Other file types are not accepted.");
      if (fileInput.current) fileInput.current.value = "";
      setFile(null);
      return;
    }
    if (next.size > maxBytes) {
      setError(
        `That file is ${formatBytes(next.size)}. The limit is ${formatBytes(maxBytes)}.`,
      );
      if (fileInput.current) fileInput.current.value = "";
      setFile(null);
      return;
    }
    setFile(next);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    if (!file) {
      setError("Choose a poster image to upload.");
      return;
    }
    if (!title.trim()) {
      setError("Add a title for your poster.");
      return;
    }
    if (!rights) {
      setError("Confirm that you have the right to share this artwork.");
      return;
    }

    setSubmitting(true);
    const form = new FormData();
    form.append("file", file);
    form.append("title", title.trim());
    if (description.trim()) form.append("description", description.trim());
    if (altText.trim()) form.append("altText", altText.trim());
    form.append("rightsConfirmed", "true");

    try {
      const response = await api.submitPoster(form);
      setCreated(response.poster);
      setTitle("");
      setDescription("");
      setAltText("");
      setRights(false);
      setFile(null);
      if (fileInput.current) fileInput.current.value = "";
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (submitError) {
      setError(
        submitError instanceof ApiError
          ? submitError.message
          : "Your poster could not be submitted. Please try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  if (status === "loading") {
    return (
      <div className="container narrow-page">
        <PageLoading label="Checking your session" />
      </div>
    );
  }

  if (!isSignedIn) {
    return (
      <div className="container narrow-page">
        <AuthPrompt title="Sign in to upload a poster">
          <p>
            Uploads use your Hack Club account, so every poster has a real
            creator. Sign in, then come back to this page.
          </p>
        </AuthPrompt>
      </div>
    );
  }

  if (created) {
    return (
      <div className="container narrow-page">
        <EmptyState
          title="Poster submitted"
          action={
            <div className="button-row">
              <Link className="button" to="/my-submissions">
                View my submissions
              </Link>
              <button
                type="button"
                className="button button-secondary"
                onClick={() => setCreated(null)}
              >
                Upload another
              </button>
            </div>
          }
        >
          <p>
            <strong>{created.title}</strong> is waiting for review. An
            administrator will check it and choose its tags. Approved posters
            appear in the public gallery.
          </p>
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="container narrow-page">
      <header className="page-head">
        <h1 className="page-title">Upload a poster</h1>
        <p className="page-subtitle">
          Share artwork from a Hack Club program, event or project. An
          administrator reviews each poster before it appears in the gallery.
        </p>
      </header>

      <form className="card form" onSubmit={(event) => void submit(event)} noValidate>
        {error ? <ErrorNotice message={error} /> : null}

        <div className="field">
          <label className="field-label" htmlFor="poster-file">
            Poster image
          </label>
          <input
            ref={fileInput}
            id="poster-file"
            className="file-input"
            type="file"
            accept="image/jpeg,image/png,image/webp"
            onChange={(event) => chooseFile(event.target.files?.[0] ?? null)}
          />
          <p className="field-hint">
            JPEG, PNG or WebP, up to {formatBytes(maxBytes)}. The image is
            checked again on the server.
          </p>
          {previewUrl ? (
            <div className="upload-preview">
              <img src={previewUrl} alt="Preview of the selected poster" />
              <p className="field-hint">
                {file?.name} · {file ? formatBytes(file.size) : ""}
              </p>
            </div>
          ) : null}
        </div>

        <div className="field">
          <label className="field-label" htmlFor="poster-title">
            Title
          </label>
          <input
            id="poster-title"
            className="text-input"
            type="text"
            value={title}
            maxLength={120}
            required
            placeholder="e.g. Blueprint launch poster"
            onChange={(event) => setTitle(event.target.value)}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="poster-description">
            Description <span className="field-optional">(optional)</span>
          </label>
          <textarea
            id="poster-description"
            className="text-input text-area"
            value={description}
            maxLength={2000}
            rows={4}
            placeholder="Say a little about this poster or the program it is for."
            onChange={(event) => setDescription(event.target.value)}
          />
        </div>

        <div className="field">
          <label className="field-label" htmlFor="poster-alt">
            Alternative text <span className="field-optional">(optional)</span>
          </label>
          <input
            id="poster-alt"
            className="text-input"
            type="text"
            value={altText}
            maxLength={500}
            placeholder="Describe the artwork for people who use screen readers."
            onChange={(event) => setAltText(event.target.value)}
          />
          <p className="field-hint">
            If you leave this empty, the title is used as the image description.
          </p>
        </div>

        <label className="checkbox-field">
          <input
            type="checkbox"
            checked={rights}
            required
            onChange={(event) => setRights(event.target.checked)}
          />
          <span>
            I made this artwork or have permission to share it, and I am happy
            for Hack Club to publish and distribute it.
          </span>
        </label>

        <div className="form-actions">
          <button className="button" type="submit" disabled={submitting}>
            {submitting ? "Uploading…" : "Submit for review"}
          </button>
          <span className="field-hint">You can check the status in My submissions.</span>
        </div>
      </form>
    </div>
  );
}
