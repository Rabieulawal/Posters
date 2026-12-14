export function PageLoading({ label = "Loading" }: { label?: string }) {
  return (
    <div className="page-loading" role="status" aria-live="polite">
      <span className="loading-bar" aria-hidden="true" />
      <span>{label}…</span>
    </div>
  );
}

export function GallerySkeleton({ count = 8 }: { count?: number }) {
  return (
    <div className="poster-grid skeleton-grid" aria-hidden="true">
      {Array.from({ length: count }, (_, index) => (
        <div className="poster-skeleton" key={index}>
          <div className="skeleton-block" style={{ aspectRatio: index % 3 === 0 ? "3 / 4" : "4 / 5" }} />
          <div className="skeleton-line" />
          <div className="skeleton-line skeleton-line-short" />
        </div>
      ))}
    </div>
  );
}
