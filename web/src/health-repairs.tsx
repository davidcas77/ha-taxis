import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { HealthRepairsResponse } from "../../shared/health.ts";
import { api } from "./api.ts";
import { Badge } from "./ui.tsx";

type HealthRepairsState = {
  result: HealthRepairsResponse | null;
  loading: boolean;
  refresh: () => Promise<void>;
};

const RepairsContext = createContext<(HealthRepairsState & { ensure: () => Promise<void> }) | null>(null);
const FRESH_FOR_MS = 30_000;

export function HealthRepairsProvider({ children }: { children: ReactNode }) {
  const [result, setResult] = useState<HealthRepairsResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const pending = useRef<Promise<void> | null>(null);
  const lastReadAt = useRef(Number.NEGATIVE_INFINITY);
  const refresh = useCallback(() => {
    if (pending.current) return pending.current;
    setLoading(true);
    const request = api
      .healthRepairs()
      .then(setResult)
      .finally(() => {
        lastReadAt.current = Date.now();
        pending.current = null;
        setLoading(false);
      });
    pending.current = request;
    return request;
  }, []);
  const ensure = useCallback(() => (Date.now() - lastReadAt.current < FRESH_FOR_MS ? Promise.resolve() : refresh()), [refresh]);
  const state = useMemo(() => ({ result, loading: loading || result === null, refresh, ensure }), [result, loading, refresh, ensure]);
  return <RepairsContext.Provider value={state}>{children}</RepairsContext.Provider>;
}

export function useHealthRepairs(): HealthRepairsState {
  const state = useContext(RepairsContext);
  if (!state) throw new Error("useHealthRepairs outside HealthRepairsProvider");
  const { ensure } = state;
  useEffect(() => void ensure(), [ensure]);
  return state;
}

export function HomeAssistantRepairsLink({
  children = "Open Repairs in Home Assistant",
  className = "text-xs text-accent hover:underline",
}: {
  children?: ReactNode;
  className?: string;
}) {
  const ingress = typeof window !== "undefined" && window.location.pathname.startsWith("/api/hassio_ingress/");
  return (
    <a className={className} href={ingress ? "/config/repairs" : "https://my.home-assistant.io/redirect/repairs/"} target="_blank" rel="noreferrer">
      {children}
    </a>
  );
}

export function HealthRepairsPanel({ result, loading }: Pick<HealthRepairsState, "result" | "loading">) {
  return (
    <section aria-labelledby="ha-repairs" aria-busy={loading} className="flex flex-col gap-2 rounded-lg border border-line bg-surface px-3 py-2">
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <h2 id="ha-repairs" className="text-sm font-semibold">
          Home Assistant Repairs{result?.ok && result.total > 0 ? ` · ${result.total}` : ""}
        </h2>
        <HomeAssistantRepairsLink />
      </div>
      {result === null ? (
        <p className="text-xs text-muted" role="status">
          Reading Home Assistant Repairs…
        </p>
      ) : !result.ok ? (
        <p className="text-xs text-muted" role="status">
          {result.error}
        </p>
      ) : result.total === 0 ? (
        <p className="text-xs text-muted">Home Assistant reports no active repairs.</p>
      ) : (
        <>
          <ul className="max-h-60 divide-y divide-line overflow-y-auto text-xs">
            {result.repairs.map((repair, index) => (
              <li key={index} className="flex flex-wrap items-baseline gap-x-3 gap-y-1 py-1.5">
                <Badge tone={repair.severity === "warning" ? "warn" : "error"}>{repair.severity[0].toUpperCase() + repair.severity.slice(1)}</Badge>
                <strong className="font-medium">{repair.title}</strong>
                <span className="text-muted">
                  {repair.domain}
                  {repair.fixable ? " · Fix available in Home Assistant" : ""}
                </span>
              </li>
            ))}
          </ul>
          {result.total > result.repairs.length && (
            <p className="text-xs text-muted">
              Showing {result.repairs.length} of {result.total} repairs.
            </p>
          )}
        </>
      )}
    </section>
  );
}
