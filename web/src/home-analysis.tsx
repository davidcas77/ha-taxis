import { useEffect, useState } from "react";
import type { HealthReport } from "../../shared/health.ts";
import type { HomeAnalysisResponse } from "../../shared/home-analysis.ts";
import { api } from "./api.ts";
import { Button } from "./ui.tsx";

export function HomeAnalysisSettings() {
  const [enabled, setEnabled] = useState<boolean | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = async () => {
    setBusy(true);
    setError(null);
    const response = await api.homeAnalysisSettings();
    if (response.ok) setEnabled(response.enabled);
    else setError(response.error);
    setBusy(false);
  };
  useEffect(() => {
    void load();
  }, []);

  const set = async (value: boolean) => {
    setBusy(true);
    setError(null);
    const response = await api.saveHomeAnalysisSettings(value);
    if (response.ok) setEnabled(response.enabled);
    else {
      setEnabled(null);
      setError(response.error);
    }
    setBusy(false);
  };

  return (
    <section aria-labelledby="home-analysis-settings" className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-3.5">
      <h2 id="home-analysis-settings" className="text-sm font-semibold">
        Automatic home analysis
      </h2>
      <p className="max-w-[72ch] text-[13px] text-muted">
        While Overview is open, the configured Strong model can rank up to eight cases from the current Health scan. It receives anonymous case numbers, issue
        types, severity, small counts and a coverage flag. Room and entity names, identifiers, states, automation configuration and traces stay in Taxis.
      </p>
      <p className="max-w-[72ch] text-[13px] text-muted">
        Off by default. Allow up to one request per 24 hours when the evidence changes. Requires enabled AI and known prices within your monthly cap. Overview
        and Health always provide local evidence and review steps.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {enabled !== null && (
          <Button tone={enabled ? "plain" : "primary"} onClick={() => void set(!enabled)} disabled={busy}>
            {enabled ? "Turn off automatic analysis" : "Enable automatic analysis"}
          </Button>
        )}
        {enabled !== null && (
          <span role="status" className="text-xs text-muted">
            Automatic analysis is {enabled ? "on" : "off"}.
          </span>
        )}
        {enabled === null && busy && (
          <span role="status" className="text-xs text-muted">
            Reading preference…
          </span>
        )}
        {error && (
          <>
            <span role="alert" className="text-xs text-danger">
              {error}
            </span>
            <Button onClick={() => void load()} disabled={busy}>
              Reload preference
            </Button>
          </>
        )}
      </div>
    </section>
  );
}

export function useHomeAnalysis(report: HealthReport | null) {
  const [attempt, setAttempt] = useState<{ report: HealthReport; result: HomeAnalysisResponse | null } | null>(null);
  useEffect(() => {
    if (!report) return;
    let active = true;
    void api.homeAnalysisSettings().then(async (settings) => {
      if (!active) return;
      if (!settings.ok || !settings.enabled) {
        setAttempt({ report, result: settings.ok ? null : settings });
        return;
      }
      setAttempt({ report, result: null });
      const result = await api.homeAnalysis(report.readAt, report.options);
      if (active) setAttempt({ report, result });
    });
    return () => {
      active = false;
    };
  }, [report]);
  return attempt?.report === report ? (attempt?.result ?? null) : null;
}

export function homeAnalysisStatus(result: HomeAnalysisResponse | null, ranked: boolean): string | null {
  if (!result) return null;
  if (!result.ok) return "Showing local priorities. Automatic analysis could not be read.";
  switch (result.status) {
    case "off":
      return null;
    case "ranked":
      return ranked ? "AI ranked cases of the same severity. Evidence and next steps come from Taxis." : "Showing local priorities for the current evidence.";
    case "setup":
      return "Showing local priorities. Enable AI and configure the Strong model in AI settings.";
    case "unpriced":
      return "Showing local priorities. Add a price for the Strong model in AI settings to enable automatic analysis.";
    case "cap":
      return "Showing local priorities. The estimated request cost exceeds the remaining monthly AI budget.";
    case "stale":
      return "Showing local priorities. Refresh Health to try automatic analysis with current evidence.";
    case "limited":
      return "Showing local priorities for new evidence. Automatic analysis can run once every 24 hours.";
    case "unchanged":
    case "unavailable":
      return "Showing local priorities. Automatic analysis was unavailable.";
    case "insufficient":
      return null;
  }
}
