import { useCallback, useEffect, useState, type FormEvent } from "react";
import { Link, useSearchParams } from "react-router-dom";
import type {
  AdminListResponse,
  AuditEntry,
  CdnQuota,
  PosterAdmin,
  TagWithCount,
} from "../../shared/types";
import { AuthPrompt } from "../components/AuthPrompt";
import { EmptyState } from "../components/EmptyState";
import { ErrorNotice } from "../components/ErrorNotice";
import { PageLoading } from "../components/Loading";
import { StatusBadge } from "../components/StatusBadge";
import { ApiError, api } from "../lib/api";
import { formatBytes, formatDate, percent } from "../lib/format";
import { useSession } from "../lib/session";
import { usePageTitle } from "../lib/usePageTitle";

type Tab = "queue" | "published" | "tags" | "admins" | "storage";

const TABS: Array<{ id: Tab; label: string }> = [
  { id: "queue", label: "Review queue" },
  { id: "published", label: "Published" },
  { id: "tags", label: "Tags" },
  { id: "admins", label: "Admins" },
  { id: "storage", label: "Storage" },
];

function errorMessage(error: unknown, fallback: string): string {
  return error instanceof ApiError ? error.message : fallback;
}

function isTab(value: string | null): value is Tab {
  return TABS.some((tab) => tab.id === value);
}

export function AdminPage() {
  usePageTitle("Admin — Hack Club Posters");
  const { status, isSignedIn, isAdmin } = useSession();
  const [searchParams] = useSearchParams();
  const tabParam = searchParams.get("tab");
  const tab: Tab = isTab(tabParam) ? tabParam : "queue";

  if (status === "loading") {
    return (
      <div className="container admin-page">
        <PageLoading label="Checking your session" />
      </div>
    );
  }

  if (!isSignedIn) {
    return (
      <div className="container admin-page">
        <AuthPrompt title="Sign in to open the admin dashboard">
          <p>Administrator tools are tied to your Hack Club account.</p>
        </AuthPrompt>
      </div>
    );
  }

  if (!isAdmin) {
    return (
      <div className="container admin-page">
        <EmptyState
          title="Administrators only"
          action={
            <Link className="button" to="/">
              Back to the gallery
            </Link>
          }
        >
          Your account does not have administrator permissions.
        </EmptyState>
      </div>
    );
  }

  return (
    <div className="container admin-page">
      <header className="page-head">
        <h1 className="page-title">Admin</h1>
        <p className="page-subtitle">
          Review submissions, manage published posters, tags, administrators and
          storage.
        </p>
      </header>

      <nav className="tabs" aria-label="Admin sections">
        {TABS.map((item) => (
          <Link
            key={item.id}
            to={`/admin?tab=${item.id}`}
            className={`tab${tab === item.id ? " is-active" : ""}`}
            aria-current={tab === item.id ? "page" : undefined}
          >
            {item.label}
          </Link>
        ))}
      </nav>

      {tab === "queue" ? <ReviewQueue /> : null}
      {tab === "published" ? <PublishedList /> : null}
      {tab === "tags" ? <TagsPanel /> : null}
      {tab === "admins" ? <AdminsPanel /> : null}
      {tab === "storage" ? <StoragePanel /> : null}
    </div>
  );
}

function TagPicker({
  tags,
  selected,
  onToggle,
  legend,
}: {
  tags: TagWithCount[];
  selected: string[];
  onToggle: (tagId: string) => void;
  legend: string;
}) {
  return (
    <fieldset className="tag-picker">
      <legend>{legend}</legend>
      {tags.length === 0 ? (
        <p className="field-hint">
          No tags exist yet. <Link to="/admin?tab=tags">Create a tag</Link> first.
        </p>
      ) : (
        <div className="tag-options">
          {tags.map((tag) => (
            <label key={tag.id} className="tag-option">
              <input
                type="checkbox"
                checked={selected.includes(tag.id)}
                onChange={() => onToggle(tag.id)}
              />
              <span>{tag.name}</span>
            </label>
          ))}
        </div>
      )}
    </fieldset>
  );
}

function ReviewQueue() {
  const [posters, setPosters] = useState<PosterAdmin[] | null>(null);
  const [tags, setTags] = useState<TagWithCount[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [queue, tagResponse] = await Promise.all([
        api.admin.posters("pending"),
        api.admin.tags(),
      ]);
      setPosters(queue.posters);
      setTags(tagResponse.tags);
    } catch {
      setError("The review queue could not load. Please try again.");
      setPosters([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (posters === null && !error) {
    return <PageLoading label="Loading the review queue" />;
  }

  return (
    <section aria-labelledby="queue-heading">
      <h2 className="section-title" id="queue-heading">
        Waiting for review
      </h2>

      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
      {notice ? (
        <p className="notice notice-success" role="status">
          {notice}
        </p>
      ) : null}

      {posters && posters.length === 0 && !error ? (
        <EmptyState title="Nothing is waiting for review">
          New submissions will show up here.
        </EmptyState>
      ) : null}

      {posters && posters.length > 0 ? (
        <div className="review-list">
          {posters.map((poster) => (
            <ReviewCard
              key={poster.id}
              poster={poster}
              tags={tags}
              onDone={(message) => {
                setPosters((current) =>
                  (current ?? []).filter((item) => item.id !== poster.id),
                );
                setNotice(message);
              }}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function ReviewCard({
  poster,
  tags,
  onDone,
}: {
  poster: PosterAdmin;
  tags: TagWithCount[];
  onDone: (message: string) => void;
}) {
  const [selected, setSelected] = useState<string[]>(poster.tags.map((tag) => tag.id));
  const [busy, setBusy] = useState<"approve" | "reject" | null>(null);
  const [rejecting, setRejecting] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);

  const toggle = (tagId: string) => {
    setSelected((current) =>
      current.includes(tagId)
        ? current.filter((id) => id !== tagId)
        : [...current, tagId],
    );
  };

  async function approve() {
    setBusy("approve");
    setError(null);
    try {
      await api.admin.approve(poster.id, selected);
      onDone(`Approved “${poster.title}”.`);
    } catch (approveError) {
      setError(errorMessage(approveError, "This poster could not be approved."));
    } finally {
      setBusy(null);
    }
  }

  async function reject(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (reason.trim().length < 3) {
      setError("Write a short reason for the rejection.");
      return;
    }
    setBusy("reject");
    setError(null);
    try {
      await api.admin.reject(poster.id, reason.trim());
      onDone(`Rejected “${poster.title}”.`);
    } catch (rejectError) {
      setError(errorMessage(rejectError, "This poster could not be rejected."));
    } finally {
      setBusy(null);
    }
  }

  return (
    <article className="review-card">
      <a
        className="review-preview"
        href={poster.cdnUrl}
        target="_blank"
        rel="noreferrer"
        aria-label={`Open ${poster.title} at full size`}
      >
        <img src={poster.cdnUrl} alt={poster.altText || poster.title} loading="lazy" />
        <span className="review-preview-hint">Open full size</span>
      </a>

      <div className="review-body">
        <div className="review-heading">
          <div>
            <h3>{poster.title}</h3>
            <p className="submission-meta">
              by {poster.creator.displayName} · {formatDate(poster.createdAt)}
            </p>
          </div>
          <StatusBadge status={poster.status} />
        </div>

        <p className="field-hint">
          {poster.file.name} · {poster.file.mimeType} · {formatBytes(poster.file.size)}
        </p>

        {poster.description ? (
          <p className="review-description">{poster.description}</p>
        ) : null}

        {poster.altText ? (
          <p className="review-alt">
            <strong>Alt text:</strong> {poster.altText}
          </p>
        ) : null}

        <TagPicker
          tags={tags}
          selected={selected}
          onToggle={toggle}
          legend="Tags for this poster (at least one to approve)"
        />

        {error ? <ErrorNotice message={error} /> : null}

        <div className="button-row">
          <button
            type="button"
            className="button"
            onClick={() => void approve()}
            disabled={busy !== null || selected.length === 0}
          >
            {busy === "approve" ? "Approving…" : "Approve"}
          </button>
          <button
            type="button"
            className="button button-secondary"
            onClick={() => setRejecting((value) => !value)}
            disabled={busy !== null}
          >
            {rejecting ? "Cancel rejection" : "Reject"}
          </button>
        </div>

        {rejecting ? (
          <form className="reject-form" onSubmit={(event) => void reject(event)}>
            <label className="field-label" htmlFor={`reason-${poster.id}`}>
              Reason for rejection
            </label>
            <textarea
              id={`reason-${poster.id}`}
              className="text-input text-area"
              rows={3}
              maxLength={500}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder="Explain what needs to change. The submitter will see this."
            />
            <button className="button button-secondary" type="submit" disabled={busy !== null}>
              {busy === "reject" ? "Sending…" : "Send rejection"}
            </button>
          </form>
        ) : null}
      </div>
    </article>
  );
}

function PublishedList() {
  const [posters, setPosters] = useState<PosterAdmin[] | null>(null);
  const [tags, setTags] = useState<TagWithCount[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [published, tagResponse] = await Promise.all([
        api.admin.posters("approved"),
        api.admin.tags(),
      ]);
      setPosters(published.posters);
      setTags(tagResponse.tags);
    } catch {
      setError("Published posters could not load. Please try again.");
      setPosters([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  if (posters === null && !error) {
    return <PageLoading label="Loading published posters" />;
  }

  return (
    <section aria-labelledby="published-heading">
      <h2 className="section-title" id="published-heading">
        Published posters
      </h2>

      {error ? <ErrorNotice message={error} onRetry={() => void load()} /> : null}
      {notice ? (
        <p className="notice notice-success" role="status">
          {notice}
        </p>
      ) : null}

      {posters && posters.length === 0 && !error ? (
        <EmptyState title="No published posters yet">
          Approved posters appear here.
        </EmptyState>
      ) : null}

      {posters && posters.length > 0 ? (
        <div className="admin-list">
          {posters.map((poster) => (
            <PublishedRow
              key={poster.id}
              poster={poster}
              tags={tags}
              onUpdated={(updated) => {
                setPosters((current) =>
                  (current ?? []).map((item) => (item.id === updated.id ? updated : item)),
                );
                setNotice(`Tags updated for “${updated.title}”.`);
              }}
              onDeleted={(title, cleanupWarning) => {
                setPosters((current) =>
                  (current ?? []).filter((item) => item.id !== poster.id),
                );
                setNotice(
                  cleanupWarning
                    ? `“${title}” was removed, but the CDN file could not be deleted. Retry it in Storage.`
                    : `“${title}” was deleted.`,
                );
              }}
            />
          ))}
        </div>
      ) : null}
    </section>
  );
}

function PublishedRow({
  poster,
  tags,
  onUpdated,
  onDeleted,
}: {
  poster: PosterAdmin;
  tags: TagWithCount[];
  onUpdated: (poster: PosterAdmin) => void;
  onDeleted: (title: string, cleanupWarning: boolean) => void;
}) {
  const [selected, setSelected] = useState<string[]>(poster.tags.map((tag) => tag.id));
  const [busy, setBusy] = useState<"tags" | "delete" | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const toggle = (tagId: string) => {
    setSelected((current) =>
      current.includes(tagId)
        ? current.filter((id) => id !== tagId)
        : [...current, tagId],
    );
  };

  async function saveTags() {
    setBusy("tags");
    setError(null);
    try {
      const response = await api.admin.replaceTags(poster.id, selected);
      setSelected(response.poster.tags.map((tag) => tag.id));
      onUpdated(response.poster);
    } catch (saveError) {
      setError(errorMessage(saveError, "The tags could not be saved."));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setBusy("delete");
    setError(null);
    try {
      const result = await api.admin.deletePoster(poster.id);
      onDeleted(poster.title, result.cleanup !== "deleted");
    } catch (deleteError) {
      setError(errorMessage(deleteError, "This poster could not be deleted."));
      setBusy(null);
    }
  }

  return (
    <details className="admin-row">
      <summary>
        <img
          className="admin-thumb"
          src={poster.cdnUrl}
          alt=""
          loading="lazy"
          decoding="async"
        />
        <span className="admin-row-main">
          <span className="admin-row-title">{poster.title}</span>
          <span className="submission-meta">
            {poster.creator.displayName} · {formatDate(poster.createdAt)}
          </span>
        </span>
        <span className="admin-row-tags">
          {poster.tags.length === 0 ? (
            <span className="needs-tag">Needs a tag</span>
          ) : (
            poster.tags.map((tag) => (
              <span className="tag-label" key={tag.id}>
                {tag.name}
              </span>
            ))
          )}
        </span>
      </summary>

      <div className="admin-row-body">
        <TagPicker
          tags={tags}
          selected={selected}
          onToggle={toggle}
          legend="Tags"
        />
        {error ? <ErrorNotice message={error} /> : null}
        <div className="button-row">
          <button
            type="button"
            className="button button-small"
            onClick={() => void saveTags()}
            disabled={busy !== null}
          >
            {busy === "tags" ? "Saving…" : "Save tags"}
          </button>
          <button
            type="button"
            className="button button-small button-danger"
            onClick={() => void remove()}
            disabled={busy !== null}
          >
            {busy === "delete"
              ? "Deleting…"
              : confirming
                ? "Yes, delete this poster"
                : "Delete poster"}
          </button>
          {confirming ? (
            <button
              type="button"
              className="button button-small button-quiet"
              onClick={() => setConfirming(false)}
              disabled={busy !== null}
            >
              Cancel
            </button>
          ) : null}
        </div>
        {confirming ? (
          <p className="field-hint">
            Deleting removes the poster from the site and tries to delete the
            original file from the CDN. This cannot be undone.
          </p>
        ) : null}
      </div>
    </details>
  );
}

function TagsPanel() {
  const [tags, setTags] = useState<TagWithCount[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [creating, setCreating] = useState(false);

  const load = useCallback(async () => {
    setError(null);
    try {
      const response = await api.admin.tags();
      setTags(response.tags);
    } catch {
      setError("Tags could not load. Please try again.");
      setTags([]);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim()) return;
    setCreating(true);
    setError(null);
    try {
      const response = await api.admin.createTag(name.trim());
      setTags((current) => [...(current ?? []), response.tag]);
      setName("");
      setNotice(`Created “${response.tag.name}”.`);
    } catch (createError) {
      setError(errorMessage(createError, "The tag could not be created."));
    } finally {
      setCreating(false);
    }
  }

  if (tags === null && !error) return <PageLoading label="Loading tags" />;

  return (
    <section aria-labelledby="tags-heading">
      <h2 className="section-title" id="tags-heading">
        Tags
      </h2>
      <p className="section-note">
        Tags group posters by program or event. They are the only gallery filter.
      </p>

      <form className="inline-form" onSubmit={(event) => void create(event)}>
        <label className="visually-hidden" htmlFor="new-tag-name">
          New tag name
        </label>
        <input
          id="new-tag-name"
          className="text-input"
          type="text"
          value={name}
          maxLength={40}
          placeholder="New tag name, e.g. Blueprint"
          onChange={(event) => setName(event.target.value)}
        />
        <button className="button button-small" type="submit" disabled={creating || !name.trim()}>
          {creating ? "Adding…" : "Add tag"}
        </button>
      </form>

      {error ? <ErrorNotice message={error} /> : null}
      {notice ? (
        <p className="notice notice-success" role="status">
          {notice}
        </p>
      ) : null}

      {tags && tags.length === 0 ? (
        <EmptyState title="No tags yet">
          Add the first tag before you approve a poster.
        </EmptyState>
      ) : null}

      {tags && tags.length > 0 ? (
        <ul className="tag-admin-list">
          {tags.map((tag) => (
            <TagRow
              key={tag.id}
              tag={tag}
              onChanged={(updated) => {
                setTags((current) =>
                  (current ?? []).map((item) => (item.id === updated.id ? updated : item)),
                );
                setNotice(`Renamed to “${updated.name}”.`);
              }}
              onDeleted={(affected) => {
                setTags((current) => (current ?? []).filter((item) => item.id !== tag.id));
                setNotice(
                  `Deleted “${tag.name}”. ${
                    affected > 0
                      ? `${affected} poster${affected === 1 ? "" : "s"} ${
                          affected === 1 ? "no longer uses" : "no longer use"
                        } this tag.`
                      : ""
                  }`,
                );
              }}
              onError={setError}
            />
          ))}
        </ul>
      ) : null}
    </section>
  );
}

function TagRow({
  tag,
  onChanged,
  onDeleted,
  onError,
}: {
  tag: TagWithCount;
  onChanged: (tag: TagWithCount) => void;
  onDeleted: (affectedPosters: number) => void;
  onError: (message: string | null) => void;
}) {
  const [name, setName] = useState(tag.name);
  const [busy, setBusy] = useState<"rename" | "delete" | null>(null);
  const [confirming, setConfirming] = useState(false);

  async function rename(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!name.trim() || name.trim() === tag.name) return;
    setBusy("rename");
    onError(null);
    try {
      const response = await api.admin.renameTag(tag.id, name.trim());
      onChanged(response.tag);
    } catch (renameError) {
      onError(errorMessage(renameError, "The tag could not be renamed."));
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    if (!confirming) {
      setConfirming(true);
      return;
    }
    setBusy("delete");
    onError(null);
    try {
      const result = await api.admin.deleteTag(tag.id);
      onDeleted(result.affectedPosters);
    } catch (deleteError) {
      onError(errorMessage(deleteError, "The tag could not be deleted."));
      setBusy(null);
    }
  }

  return (
    <li className="tag-admin-row">
      <form className="tag-rename" onSubmit={(event) => void rename(event)}>
        <label className="visually-hidden" htmlFor={`tag-${tag.id}`}>
          Tag name
        </label>
        <input
          id={`tag-${tag.id}`}
          className="text-input text-input-small"
          type="text"
          value={name}
          maxLength={40}
          onChange={(event) => setName(event.target.value)}
        />
        <button type="submit" className="button button-small button-quiet" disabled={busy !== null}>
          Save
        </button>
      </form>
      <span className="tag-slug">/{tag.slug}</span>
      <span className="submission-meta">
        {tag.posterCount} poster{tag.posterCount === 1 ? "" : "s"}
      </span>
      <span className="tag-row-actions">
        <button
          type="button"
          className="button button-small button-danger"
          onClick={() => void remove()}
          disabled={busy !== null}
        >
          {busy === "delete" ? "Deleting…" : confirming ? "Confirm delete" : "Delete"}
        </button>
        {confirming ? (
          <button
            type="button"
            className="button button-small button-quiet"
            onClick={() => setConfirming(false)}
            disabled={busy !== null}
          >
            Cancel
          </button>
        ) : null}
      </span>
    </li>
  );
}

function AdminsPanel() {
  const { session, refresh } = useSession();
  const [admins, setAdmins] = useState<AdminListResponse["admins"]>([]);
  const [invites, setInvites] = useState<AdminListResponse["invites"]>([]);
  const [adminInput, setAdminInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const response = await api.admin.admins();
      setAdmins(response.admins);
      setInvites(response.invites);
    } catch {
      setError("Administrators could not load. Please try again.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function add(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const value = adminInput.trim();
    if (!value) return;
    setBusy("add");
    setError(null);
    try {
      const result = await api.admin.addAdmin(
        value.includes("@") ? { email: value } : { identityId: value },
      );
      setAdminInput("");
      setNotice(
        "invite" in result
          ? "Invitation saved. They become an administrator after signing in with that email."
          : "Administrator added.",
      );
      await load();
      await refresh();
    } catch (addError) {
      setError(errorMessage(addError, "The administrator could not be added."));
    } finally {
      setBusy(null);
    }
  }

  async function remove(target: string) {
    setBusy(target);
    setError(null);
    try {
      await api.admin.removeAdmin(target);
      setNotice("Administrator removed.");
      await load();
      await refresh();
    } catch (removeError) {
      setError(errorMessage(removeError, "The administrator could not be removed."));
    } finally {
      setBusy(null);
    }
  }

  async function cancelInvite(email: string) {
    const key = `invite:${email}`;
    setBusy(key);
    setError(null);
    try {
      await api.admin.removeAdminInvite(email);
      setNotice("Invitation cancelled.");
      await load();
    } catch (cancelError) {
      setError(errorMessage(cancelError, "The invitation could not be cancelled."));
    } finally {
      setBusy(null);
    }
  }

  if (loading) return <PageLoading label="Loading administrators" />;

  const isLastAdmin = admins.length <= 1;

  return (
    <section aria-labelledby="admins-heading">
      <h2 className="section-title" id="admins-heading">
        Administrators
      </h2>
      <p className="section-note">
        Add people by their Hack Club identity id or by their verified email.
        Email promotions can be made before their first sign-in; the invitation
        is applied automatically when they sign in.
      </p>

      <form className="inline-form" onSubmit={(event) => void add(event)}>
        <label className="visually-hidden" htmlFor="new-admin-id">
          Hack Club identity id or email
        </label>
        <input
          id="new-admin-id"
          className="text-input"
          type="text"
          value={adminInput}
          maxLength={254}
          placeholder="ident!abc123 or ada@example.com"
          autoComplete="off"
          onChange={(event) => setAdminInput(event.target.value)}
        />
        <button className="button button-small" type="submit" disabled={busy !== null || !adminInput.trim()}>
          {busy === "add" ? "Adding…" : "Add admin"}
        </button>
      </form>

      {error ? <ErrorNotice message={error} /> : null}
      {notice ? (
        <p className="notice notice-success" role="status">
          {notice}
        </p>
      ) : null}
      {isLastAdmin ? (
        <p className="field-hint">The last administrator cannot be removed.</p>
      ) : null}

      <ul className="admin-people">
        {admins.map((admin) => (
          <li className="admin-person" key={admin.identityId}>
            <span className="avatar" aria-hidden="true">
              {admin.displayName
                ? admin.displayName
                    .split(/\s+/)
                    .slice(0, 2)
                    .map((part) => part[0]?.toUpperCase() ?? "")
                    .join("")
                : "?"}
            </span>
            <span className="admin-person-main">
              <span className="admin-person-name">
                {admin.displayName || "Has not signed in yet"}
                {admin.isSelf || admin.identityId === session?.user?.identityId ? (
                  <span className="tag-label">You</span>
                ) : null}
              </span>
              <span className="identity-id">{admin.identityId}</span>
              {admin.email ? (
                <span className="submission-meta">{admin.email}</span>
              ) : null}
              <span className="submission-meta">Added {formatDate(admin.createdAt)}</span>
            </span>
            <button
              type="button"
              className="button button-small button-danger"
              onClick={() => void remove(admin.identityId)}
              disabled={busy !== null || isLastAdmin}
            >
              {busy === admin.identityId ? "Removing…" : "Remove"}
            </button>
          </li>
        ))}
      </ul>

      {invites.length > 0 ? (
        <>
          <h3 className="subsection-title">Pending invitations</h3>
          <p className="section-note">
            These emails become administrators when they sign in with HCA and
            share a verified email.
          </p>
          <ul className="admin-people">
            {invites.map((invite) => (
              <li className="admin-person" key={invite.email}>
                <span className="avatar" aria-hidden="true">
                  @
                </span>
                <span className="admin-person-main">
                  <span className="admin-person-name">{invite.email}</span>
                  <span className="submission-meta">
                    Invited {formatDate(invite.createdAt)}
                  </span>
                </span>
                <button
                  type="button"
                  className="button button-small button-quiet"
                  onClick={() => void cancelInvite(invite.email)}
                  disabled={busy !== null}
                >
                  {busy === `invite:${invite.email}` ? "Cancelling…" : "Cancel invite"}
                </button>
              </li>
            ))}
          </ul>
        </>
      ) : null}
    </section>
  );
}

const ACTION_LABELS: Record<string, string> = {
  "poster.approve": "Approved a poster",
  "poster.reject": "Rejected a poster",
  "poster.delete": "Deleted a poster",
  "poster.tags.update": "Changed poster tags",
  "poster.cdn_cleanup_failed": "CDN cleanup failed",
  "poster.cdn_cleanup_retry": "Retried CDN cleanup",
  "tag.create": "Created a tag",
  "tag.rename": "Renamed a tag",
  "tag.delete": "Deleted a tag",
  "admin.add": "Added an administrator",
  "admin.remove": "Removed an administrator",
  "admin.bootstrap": "Created the first administrator",
  "admin.invite": "Invited an administrator by email",
  "admin.invite.accept": "Accepted an administrator invitation",
  "admin.invite.cancel": "Cancelled an administrator invitation",
};

function StoragePanel() {
  const [quota, setQuota] = useState<CdnQuota | null>(null);
  const [quotaError, setQuotaError] = useState<string | null>(null);
  const [deleted, setDeleted] = useState<PosterAdmin[]>([]);
  const [audit, setAudit] = useState<AuditEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [detailsError, setDetailsError] = useState<string | null>(null);
  const [retrying, setRetrying] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadQuota = useCallback(async () => {
    setQuotaError(null);
    try {
      setQuota(await api.admin.cdnQuota());
    } catch (error) {
      setQuotaError(errorMessage(error, "Storage information is unavailable right now."));
    }
  }, []);

  const loadDetails = useCallback(async () => {
    setDetailsError(null);
    try {
      const [deletedResponse, auditResponse] = await Promise.all([
        api.admin.posters("deleted"),
        api.admin.audit(20),
      ]);
      setDeleted(deletedResponse.posters);
      setAudit(auditResponse.entries);
    } catch {
      setDetailsError("Cleanup and activity information could not load.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadQuota();
    void loadDetails();
  }, [loadQuota, loadDetails]);

  async function retry(posterId: string) {
    setRetrying(posterId);
    setNotice(null);
    try {
      const result = await api.admin.retryCleanup(posterId);
      setDeleted((current) =>
        current.map((poster) =>
          poster.id === posterId
            ? {
                ...poster,
                cleanupStatus: result.cleanup === "deleted" ? "deleted" : "failed",
              }
            : poster,
        ),
      );
      setNotice(
        result.cleanup === "deleted"
          ? "The CDN file was deleted."
          : "The CDN file still could not be deleted. Try again later.",
      );
      await loadQuota();
    } catch (error) {
      setNotice(errorMessage(error, "The cleanup could not be retried."));
    } finally {
      setRetrying(null);
    }
  }

  if (loading) return <PageLoading label="Loading storage information" />;

  const usedPercent = quota ? percent(quota.storageUsed, quota.storageLimit) : 0;
  const failedCleanups = deleted.filter((poster) => poster.cleanupStatus !== "deleted");

  return (
    <section aria-labelledby="storage-heading">
      <h2 className="section-title" id="storage-heading">
        Storage
      </h2>

      {quotaError ? (
        <ErrorNotice message={quotaError} onRetry={() => void loadQuota()} />
      ) : null}

      {quota ? (
        <div className="quota-card">
          <div className="quota-heading">
            <span className="quota-tier">Tier: {quota.quotaTier.replace(/_/g, " ")}</span>
            <span className="quota-percent">{usedPercent.toFixed(1)}% used</span>
          </div>
          <div
            className="quota-bar"
            role="img"
            aria-label={`${usedPercent.toFixed(1)} percent of poster storage used`}
          >
            <span style={{ width: `${Math.max(1, usedPercent)}%` }} />
          </div>
          <p className="quota-numbers">
            {formatBytes(quota.storageUsed)} of {formatBytes(quota.storageLimit)} used
          </p>
          <p className="field-hint">
            This comes from the Hack Club CDN account that stores poster
            originals. Limits depend on the account tier.
          </p>
        </div>
      ) : null}

      {detailsError ? (
        <ErrorNotice message={detailsError} onRetry={() => void loadDetails()} />
      ) : null}

      {notice ? (
        <p className="notice notice-info" role="status">
          {notice}
        </p>
      ) : null}

      <h3 className="subsection-title">Files that need cleanup</h3>
      {failedCleanups.length === 0 ? (
        <p className="field-hint">No failed CDN deletions. Everything is tidy.</p>
      ) : (
        <ul className="cleanup-list">
          {failedCleanups.map((poster) => (
            <li key={poster.id}>
              <span>
                <strong>{poster.title}</strong>{" "}
                <span className="submission-meta">
                  {poster.cleanupStatus === "failed" ? "CDN deletion failed" : "Not attempted"}
                </span>
              </span>
              <button
                type="button"
                className="button button-small button-quiet"
                onClick={() => void retry(poster.id)}
                disabled={retrying !== null}
              >
                {retrying === poster.id ? "Retrying…" : "Retry cleanup"}
              </button>
            </li>
          ))}
        </ul>
      )}

      <h3 className="subsection-title">Recent admin activity</h3>
      {audit.length === 0 ? (
        <p className="field-hint">No activity yet.</p>
      ) : (
        <ul className="audit-list">
          {audit.map((entry) => (
            <li key={entry.id}>
              <span className="audit-action">
                {ACTION_LABELS[entry.action] ?? entry.action}
              </span>
              <span className="submission-meta">
                {entry.actor?.displayName ?? "Unknown"} · {formatDate(entry.createdAt)}
                {entry.targetId ? ` · ${entry.targetId.slice(0, 8)}` : ""}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
