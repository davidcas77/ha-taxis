import { useEffect, useState } from "react";
import type { HomeMotionLightResponse, HomeMotionLightSample } from "../../shared/room-motion-light.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";
import { MotionLightEvidence, motionLightSummary, MotionLightTime } from "./motion-light-evidence.tsx";
import { AI_SETTINGS, type Route } from "./route.ts";
import { Button } from "./ui.tsx";

type MotionLightStatus = Extract<HomeMotionLightResponse, { ok: true }>;
type Go = (route: Route) => void;

function monitorSummary({ monitorEnabled, enabled, running, snapshot, lastAttemptAt }: MotionLightStatus) {
  if (!enabled) return "Off";
  if (!monitorEnabled) return "Paused with Local Home monitor";
  if (running) return "Checking Recorder history…";
  if (snapshot) return "On";
  return lastAttemptAt ? "No recent observation" : "Waiting for the first check";
}

export function HomeMotionLightSettings({ monitorEnabled }: { monitorEnabled: boolean | undefined }) {
  const [settings, setSettings] = useState<MotionLightStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(true);

  const read = async (enabled?: boolean) => {
    setBusy(true);
    setError(null);
    const response = enabled === undefined ? await api.homeMotionLight() : await api.saveHomeMotionLight(enabled);
    if (response.ok) setSettings(response);
    else setError(response.error);
    setBusy(false);
  };
  useEffect(() => {
    void read();
  }, []);
  const statusSettings = settings && { ...settings, monitorEnabled: monitorEnabled ?? settings.monitorEnabled };

  return (
    <section aria-labelledby="home-motion-light-settings" className="grid gap-2 rounded-lg border border-line bg-surface p-3.5">
      <h2 id="home-motion-light-settings" className="text-sm font-semibold">
        Motion and light monitor
      </h2>
      <p className="max-w-[72ch] text-[13px] text-muted">
        With Local Home monitor on, Taxis checks the last 24 hours for up to one room pair about once an hour. It rotates through eligible motion detectors and
        lights. This check is off by default.
      </p>
      <p className="max-w-[72ch] text-xs text-muted">
        Recorder reads stay local. Taxis keeps the latest observation and latest pattern temporarily in memory. It sends nothing to AI providers and makes no
        Home Assistant changes.
      </p>
      {statusSettings?.available && (
        <div className="flex flex-wrap items-center gap-2">
          <Button tone={statusSettings.enabled ? "plain" : "primary"} onClick={() => void read(!statusSettings.enabled)} disabled={busy}>
            {statusSettings.enabled ? "Pause motion and light monitoring" : "Enable motion and light monitoring"}
          </Button>
          <span role="status" className="text-xs text-muted">
            {monitorSummary(statusSettings)}
          </span>
          {!statusSettings.monitorEnabled && <p className="text-xs text-muted">Enable Local Home monitoring above to start checking.</p>}
        </div>
      )}
      {!settings && busy && (
        <p role="status" className="text-xs text-muted">
          Reading monitor preference…
        </p>
      )}
      {settings && !settings.available && <p className="text-xs text-muted">Available in the supervised Taxis app.</p>}
      {error && (
        <div className="flex flex-wrap items-center gap-2">
          <span role="alert" className="text-xs text-danger">
            {error}
          </span>
          <Button onClick={() => void read()} disabled={busy}>
            Reload monitor preference
          </Button>
        </div>
      )}
    </section>
  );
}

function MonitorSample({ h, go, sample, label }: { h: Hierarchy; go: Go; sample: HomeMotionLightSample; label: string }) {
  const room = h.areas[sample.areaId];
  const { rotation } = sample;
  return (
    <section aria-label={label} className="grid min-w-0 gap-2 rounded-md border border-line p-2.5">
      <div className="grid gap-1">
        <h4 className="font-semibold">{label}</h4>
        <p className="wrap-anywhere">
          {room ? (
            <button type="button" className="rounded font-semibold text-accent hover:underline" onClick={() => go({ page: "guide", areaId: room.id })}>
              Open {room.name}
            </button>
          ) : (
            sample.areaId
          )}
          {" · "}
          <span className="text-muted">
            Checked <MotionLightTime value={sample.checkedAt} />
          </span>
        </p>
        <p className="wrap-anywhere text-muted">
          {h.entities[sample.motion]?.name ?? sample.motion} and {h.entities[sample.light]?.name ?? sample.light}
        </p>
        <p className="text-muted">
          Room {rotation.roomPosition} of {rotation.eligibleRooms} · Pair {rotation.pairPosition} of {rotation.pairsInRoom} in this room ·{" "}
          {rotation.eligiblePairs} eligible pairs in total
        </p>
      </div>
      <MotionLightEvidence result={sample} motion={sample.motion} light={sample.light} />
    </section>
  );
}

export function useHomeMotionLight() {
  const [result, setResult] = useState<HomeMotionLightResponse | null>(null);
  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    const load = async () => {
      const current = await api.homeMotionLight();
      if (!active) return;
      setResult(current);
      const shouldPoll = !current.ok || (current.available && current.enabled && current.monitorEnabled);
      if (shouldPoll) timer = setTimeout(() => void load(), 30_000);
    };
    void load();
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, []);
  return result;
}

export const MOTION_LIGHT_UNREAD = "Could not read the motion and light monitor. Retrying in 30 seconds.";

// What the Overview says: that it could not be read, or a pattern found while the check is running.
export function motionLightNews(result: HomeMotionLightResponse | null, h: Hierarchy): string | null {
  if (result?.ok === false) return MOTION_LIGHT_UNREAD;
  if (!result?.ok || !result.available || !result.enabled || !result.monitorEnabled || !result.finding) return null;
  const room = h.areas[result.finding.areaId]?.name;
  return `${room ? `${room} · ` : ""}${motionLightSummary(result.finding.observation)}`;
}

export function HomeMotionLightStatus({ h, go }: { h: Hierarchy; go: Go }) {
  const result = useHomeMotionLight();
  if (result?.ok === false) {
    return (
      <p role="status" className="rounded-lg border border-line bg-surface px-3 py-2 text-xs text-warn">
        {MOTION_LIGHT_UNREAD}
      </p>
    );
  }
  if (!result?.ok || !result.available) return null;

  const { snapshot, finding: latestPattern, lastAttemptAt } = result;
  const latestIsPattern = latestPattern && snapshot && latestPattern.checkedAt === snapshot.checkedAt && latestPattern.areaId === snapshot.areaId;
  const patternRoom = latestPattern && h.areas[latestPattern.areaId]?.name;
  return (
    <details className="min-w-0 rounded-lg border border-line bg-surface px-3 py-2 text-xs">
      <summary className="cursor-pointer rounded font-semibold wrap-anywhere">
        <span>Motion and light monitor</span>
        <span className="ml-2 font-normal text-muted">
          {latestPattern ? `${patternRoom ? `${patternRoom} · ` : ""}${motionLightSummary(latestPattern.observation)}` : monitorSummary(result)}
        </span>
      </summary>
      <div className="mt-2 grid gap-2">
        <div className="flex flex-wrap justify-between gap-2">
          <p role="status" className="text-muted">
            {monitorSummary(result)}
          </p>
          <button type="button" className="font-medium text-accent hover:underline" onClick={() => go(AI_SETTINGS)}>
            Manage motion and light monitoring
          </button>
        </div>
        <p className="text-muted">Each check covers one pair and the last 24 hours. Results are local and reflect only Recorder coverage for that pair.</p>
        {lastAttemptAt && lastAttemptAt !== snapshot?.checkedAt && (
          <p className="text-muted">
            Last attempt <MotionLightTime value={lastAttemptAt} />
          </p>
        )}
        {latestPattern && <MonitorSample h={h} go={go} sample={latestPattern} label={latestIsPattern ? "Latest observation" : "Latest pattern"} />}
        {snapshot && !latestIsPattern && <MonitorSample h={h} go={go} sample={snapshot} label="Latest observation" />}
      </div>
    </details>
  );
}
