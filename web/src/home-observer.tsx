import { useEffect, useState } from "react";
import { HEALTH_CHECK_LABEL } from "../../shared/health.ts";
import type { HomeObserverResponse, HomeObserverSettingsResponse } from "../../shared/home-observer.ts";
import { api } from "./api.ts";
import { HomeInvestigationSettingsPanel } from "./home-investigation.tsx";
import { HomeMotionLightSettings } from "./home-motion-light.tsx";
import { AI_SETTINGS, type Route } from "./route.ts";
import { Button } from "./ui.tsx";

export function HomeObserverSettings({ jevVersion }: { jevVersion: number }) {
  const [settings, setSettings] = useState<HomeObserverSettingsResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const load = async () => {
    setBusy(true);
    setSettings(await api.homeObserverSettings());
    setBusy(false);
  };
  useEffect(() => {
    void load();
  }, []);

  const set = async (enabled: boolean) => {
    setBusy(true);
    setSettings(await api.saveHomeObserverSettings(enabled));
    setBusy(false);
  };
  return (
    <div className="flex flex-col gap-3">
      <section aria-labelledby="home-monitor-settings" className="flex flex-col gap-2 rounded-lg border border-line bg-surface p-3.5">
        <h2 id="home-monitor-settings" className="text-sm font-semibold">
          Local Home monitor
        </h2>
        <p className="max-w-[72ch] text-[13px] text-muted">
          While the supervised Taxis app runs, check sensor reporting and helper membership about once an hour. Health shows what changed since the previous
          check, and Overview mentions a change. This works without an AI provider and only reads from Home Assistant.
        </p>
        {settings?.ok && settings.available && (
          <div className="flex flex-wrap items-center gap-2">
            <Button tone={settings.enabled ? "plain" : "primary"} onClick={() => void set(!settings.enabled)} disabled={busy}>
              {settings.enabled ? "Pause Home monitoring" : "Enable Home monitoring"}
            </Button>
            <span role="status" className="text-xs text-muted">
              Monitoring is {settings.enabled ? "on" : "off"}.
            </span>
          </div>
        )}
        {!settings && (
          <p role="status" className="text-xs text-muted">
            Reading monitor preference…
          </p>
        )}
        {settings?.ok && !settings.available && <p className="text-xs text-muted">Available in the supervised Taxis app.</p>}
        {settings?.ok === false && (
          <div className="flex flex-wrap items-center gap-2">
            <span role="alert" className="text-xs text-danger">
              {settings.error}
            </span>
            <Button onClick={() => void load()} disabled={busy}>
              Reload monitor preference
            </Button>
          </div>
        )}
      </section>
      <HomeMotionLightSettings monitorEnabled={settings?.ok ? settings.enabled : undefined} />
      <HomeInvestigationSettingsPanel monitorEnabled={settings?.ok ? settings.enabled : undefined} jevVersion={jevVersion} />
    </div>
  );
}

const asLocalTime = (iso: string) => new Date(iso).toLocaleString();

export function useHomeObserver() {
  const [result, setResult] = useState<HomeObserverResponse | null>(null);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      const current = await api.homeObserver();
      if (!active) return;
      setResult(current);
      if (current.ok && current.enabled) timer = setTimeout(() => void load(), 30_000);
    };
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);
  return result;
}

const CHANGED = "Reporting or helper membership issues changed since the previous check.";

type Snapshot = Extract<HomeObserverResponse, { ok: true }>["snapshot"];
const changedChecks = (snapshot: Snapshot) =>
  snapshot?.changes.filter(({ detected, cleared, escalated, inputsChanged }) => detected || cleared || escalated || inputsChanged) ?? [];

// What the Overview says: only a change, a failure or an old observation while monitoring is on.
export function observerNews(result: HomeObserverResponse | null): string | null {
  if (!result?.ok || !result.available || !result.enabled) return null;
  if (result.failed) return "The latest check did not complete.";
  if (result.stale) return "The last observation is out of date.";
  return changedChecks(result.snapshot).length ? CHANGED : null;
}

export function HomeObserverStatus({ go }: { go: (route: Route) => void }) {
  const result = useHomeObserver();
  if (!result?.ok || !result.available) return null;
  const { snapshot, lastAttemptAt } = result;
  const changed = changedChecks(snapshot);
  const summary = !result.enabled
    ? "Monitoring is paused."
    : result.running
      ? "Checking sensor reporting and helper membership…"
      : result.failed
        ? snapshot
          ? "The latest check did not complete. Showing the last successful observation."
          : "The latest check did not complete."
        : !snapshot
          ? "Waiting for the first check."
          : result.stale
            ? "The last observation is out of date."
            : snapshot.comparison === "baseline"
              ? "First observation recorded. Changes will appear after the next check."
              : changed.length
                ? CHANGED
                : "No changes in the issues this monitor observed.";
  return (
    <section aria-labelledby="home-observation-heading" className="grid gap-1.5 rounded-lg border border-line bg-surface px-3 py-2 text-xs">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="home-observation-heading" className="font-semibold">
          Local Home monitor
        </h3>
        <button type="button" className="font-medium text-accent hover:underline" onClick={() => go(AI_SETTINGS)}>
          Manage monitoring
        </button>
      </div>
      <p role="status" className={!result.running && result.enabled && (result.failed || result.stale) ? "text-warn" : "text-muted"}>
        {summary}
      </p>
      {snapshot && (
        <p className="text-muted">
          Last observation <time dateTime={snapshot.readAt}>{asLocalTime(snapshot.readAt)}</time> · {snapshot.caseCount} reporting or helper membership{" "}
          {snapshot.caseCount === 1 ? "issue" : "issues"}
        </p>
      )}
      {lastAttemptAt && (
        <p className="text-muted">
          Last attempt <time dateTime={lastAttemptAt}>{asLocalTime(lastAttemptAt)}</time>
        </p>
      )}
      {snapshot?.comparison === "partial" && (
        <p className="text-warn">Too many issues to compare every case. Counts reflect the cases that could be tracked.</p>
      )}
      {changed.length > 0 && (
        <ul className="grid gap-1">
          {changed.map(({ check, detected, cleared, escalated, inputsChanged }) => (
            <li key={check} className="flex flex-wrap items-baseline gap-2">
              <button type="button" className="font-medium text-accent hover:underline" onClick={() => go({ page: "health", check })}>
                {HEALTH_CHECK_LABEL[check]}
              </button>
              {[
                detected ? `${detected} detected` : "",
                cleared ? `${cleared} no longer reported` : "",
                escalated ? `${escalated} more severe` : "",
                inputsChanged ? `${inputsChanged} changed affected inputs` : "",
              ]
                .filter(Boolean)
                .join(" · ")}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
