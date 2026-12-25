/** Shown while a route segment is loading. Full height, so the footer is not in view and then pushed away. */
export default function Loading() {
  return (
    <div role="status" aria-live="polite" className="flex min-h-screen flex-1 items-center justify-center bg-canvas">
      <div className="flex items-center gap-3 text-sm text-slate-400">
        <span className="h-5 w-5 animate-spin rounded-full border-2 border-cyan-400/30 border-t-cyan-400" aria-hidden="true" />
        Loading…
      </div>
    </div>
  );
}
