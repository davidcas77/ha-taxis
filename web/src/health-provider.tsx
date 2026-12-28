import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { DEFAULT_HEALTH_OPTIONS, type HealthOptions, type HealthReport } from "../../shared/health/types.ts";
import { api } from "./api.ts";
import { HealthRepairsProvider } from "./health-repairs.tsx";
import { useTaxis } from "./state.tsx";

type HealthContext = {
  report: HealthReport | null;
  loading: boolean;
  error: string | null;
  options: HealthOptions;
  setOptions: (o: HealthOptions) => void;
  refresh: () => Promise<void>;
  want: () => void;
};

const Ctx = createContext<HealthContext | null>(null);

// Keep one report for the shell count and pages that read Health.
export function HealthProvider({ children }: { children: ReactNode }) {
  const { version, hierarchy } = useTaxis();
  const [report, setReport] = useState<HealthReport | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [options, setOptions] = useState<HealthOptions>(DEFAULT_HEALTH_OPTIONS);
  const [wanted, setWanted] = useState(false);
  const latest = useRef(0);

  const load = useCallback(
    async (refresh: boolean) => {
      const n = ++latest.current;
      setLoading(true);
      const r = await api.healthReport(refresh, options);
      if (n !== latest.current) return;
      if (r.ok) {
        setReport(r.report);
        setError(null);
      } else setError(r.error);
      setLoading(false);
    },
    [options],
  );

  const fetchedAt = hierarchy?.fetchedAt ?? "";
  useEffect(() => {
    if (wanted && fetchedAt) void load(false);
  }, [wanted, fetchedAt, version, load]);

  const want = useCallback(() => setWanted(true), []);
  const refresh = useCallback(() => load(true), [load]);
  const value = useMemo(() => ({ report, loading, error, options, setOptions, refresh, want }), [report, loading, error, options, refresh, want]);
  return (
    <Ctx.Provider value={value}>
      <HealthRepairsProvider>{children}</HealthRepairsProvider>
    </Ctx.Provider>
  );
}

export function useHealth(): HealthContext {
  const v = useContext(Ctx);
  if (!v) throw new Error("useHealth outside HealthProvider");
  const { want } = v;
  useEffect(() => want(), [want]);
  return v;
}

// The results Health already has, without starting a scan.
export function useHealthResults(): Pick<HealthContext, "report" | "error" | "refresh"> {
  const v = useContext(Ctx);
  if (!v) throw new Error("useHealthResults outside HealthProvider");
  return v;
}

export function useHealthCounts(): { error: number; warning: number } | null {
  const v = useContext(Ctx);
  return v?.report ? { error: v.report.counts.error, warning: v.report.counts.warning } : null;
}
