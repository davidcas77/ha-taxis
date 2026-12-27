import { useStatus } from "./hooks.ts";

/** Says when what the page shows may be old. */
export function LiveStatus({ className }: { className: string }) {
  const status = useStatus();
  return (
    <p role="status" className={`text-muted empty:hidden ${className}`}>
      {status.state === "stale" && status.since !== null
        ? `Reconnecting. What you see is from ${new Date(status.since).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}.`
        : !status.loaded
          ? "Connecting…"
          : ""}
    </p>
  );
}
