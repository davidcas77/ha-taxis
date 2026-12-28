import { ArrowRight, HeartPulse } from "lucide-react";
import { useMemo, type ReactNode } from "react";
import { groupHomeHealth, orderHomeDiagnosis } from "../../shared/home-analysis.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { healthRowId } from "./health-findings.ts";
import { useHealthRepairs } from "./health-repairs.tsx";
import { useHealth } from "./health-provider.tsx";
import { homeAnalysisStatus, useHomeAnalysis } from "./home-analysis.tsx";
import { useHomeInvestigation } from "./home-investigation.tsx";
import { MOTION_LIGHT_UNREAD, motionLightNews, useHomeMotionLight } from "./home-motion-light.tsx";
import { observerNews, useHomeObserver } from "./home-observer.tsx";
import { homeHealthWithoutIncidentDuplicates, integrationIncidents, type IntegrationIncident } from "./integration-incidents.ts";
import { AI_SETTINGS, toHash } from "./route.ts";
import type { Route } from "./state.tsx";
import { Button } from "./ui.tsx";

const LINK = "rounded font-medium text-accent hover:underline";
const count = (n: number, singular: string, plural: string) => `${n.toLocaleString()} ${n === 1 ? singular : plural}`;

// One height for an issue and for its placeholder; on a phone a title has two lines.
const ROW = "min-h-[30px] max-lg:min-h-12 pointer-coarse:min-h-12";

function affected({ unavailable, unverified }: IntegrationIncident) {
  if (unavailable.length) return `${count(unavailable.length, "entity", "entities")} unavailable`;
  return unverified.length ? `${count(unverified.length, "entity", "entities")} unverified` : "impact unverified";
}

function Line({ children }: { children: ReactNode }) {
  return <p className="min-w-0 wrap-anywhere text-[13px]">{children}</p>;
}

// The Overview's problems, one line each; Health has the evidence.
export function HomeDiagnosis({ h, go }: { h: Hierarchy; go: (route: Route) => void }) {
  const { report, loading, error, refresh } = useHealth();
  const repairs = useHealthRepairs();
  const { incidents, missingEntryCount } = useMemo(() => integrationIncidents(h), [h]);
  const healthReadAt = !error && !loading ? report?.readAt : undefined;
  const localIssues = useMemo(
    () => groupHomeHealth(homeHealthWithoutIncidentDuplicates(report?.findings ?? [], incidents, healthReadAt, h.fetchedAt)),
    [report, incidents, healthReadAt, h.fetchedAt],
  );
  const reportIsOlder = report && Date.parse(report.readAt) < Date.parse(h.fetchedAt);
  const inventoryIsOlder = report && Date.parse(report.readAt) > Date.parse(h.fetchedAt);
  const integrationCoverageMissing = Object.keys(h.configEntries).length === 0 || missingEntryCount > 0;
  const analysis = useHomeAnalysis(!reportIsOlder && !error && !loading && localIssues.length >= 2 ? report : null);
  const issues = useMemo(() => orderHomeDiagnosis(localIssues, analysis), [localIssues, analysis]);
  const status = homeAnalysisStatus(analysis, issues !== localIssues);
  const investigation = useHomeInvestigation(healthReadAt);
  const plan = investigation?.ok && investigation.available && investigation.mode !== "paused" ? investigation.plan : null;
  const monitor = observerNews(useHomeObserver());
  const motionRead = useHomeMotionLight();
  const motion = motionLightNews(motionRead, h);
  const news = [
    { name: "Home investigation", text: plan?.title },
    { name: "Local Home monitor", text: monitor },
    { name: "Motion and light monitor", text: motionRead?.ok === false ? null : motion },
  ];
  const repairCount = repairs.result?.ok ? repairs.result.total : 0;
  return (
    <section aria-labelledby="home-health" className="flex min-w-0 flex-col gap-2 rounded-xl border border-line bg-surface p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h2 id="home-health" className="flex items-center gap-1.5 text-base font-semibold">
          <HeartPulse className="size-4 text-accent" aria-hidden /> Needs attention
        </h2>
        <Button tone="ghost" onClick={() => go({ page: "health" })}>
          Open Health <ArrowRight className="size-4" aria-hidden />
        </Button>
      </div>
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-xs text-warn">
          {report ? "Showing the last Health report. The latest check failed." : "Health checks could not be read."}
          <Button onClick={() => void refresh()} disabled={loading}>
            Retry Health
          </Button>
        </div>
      )}
      {!error && (loading || !report) && (
        <p role="status" className="sr-only">
          {report ? "Updating the diagnosis…" : "Reading Health checks…"}
        </p>
      )}
      {reportIsOlder && !error && !loading && (
        <p role="status" className="text-xs text-warn">
          The Health report predates the room inventory. Refresh Health to compare them.
        </p>
      )}
      {inventoryIsOlder && incidents.length > 0 && (
        <p className="text-xs text-warn">Integration evidence uses an earlier Home Assistant read. Use Refresh to update the home inventory.</p>
      )}
      {incidents.length > 0 && (
        <details aria-label="Integrations with a problem" className="min-w-0 rounded-md bg-warn-soft px-2 py-1.5">
          <summary className="cursor-pointer rounded text-[13px] font-medium wrap-anywhere">
            {incidents.length === 1 ? `${incidents[0].entry.title} has a problem` : `${incidents.length} integrations have a problem`}
          </summary>
          <ul className="mt-1 grid gap-0.5 text-xs">
            {incidents.map((incident) => (
              <li key={incident.entry.id} className="wrap-anywhere">
                <strong className="font-medium">{incident.entry.title}</strong> · {affected(incident)}
              </li>
            ))}
          </ul>
          <a href={toHash({ page: "health", part: "integrations" })} className={`${LINK} mt-1 inline-block text-xs`}>
            Details in Health
          </a>
        </details>
      )}
      {/* The room the first report will take, so nothing below moves when it arrives. */}
      {!report && !error && (
        <>
          <ol aria-hidden className="divide-y divide-line">
            {[0, 1, 2, 3, 4].map((index) => (
              <li key={index} className={index >= 3 ? "max-lg:hidden" : undefined}>
                <span className={`flex items-center px-1 ${ROW}`}>
                  <span className="block h-3 w-48 rounded bg-sunken" />
                </span>
              </li>
            ))}
          </ol>
          <p aria-hidden className="text-xs">
            &nbsp;
          </p>
        </>
      )}
      {issues.length > 0 && (
        <ol className="divide-y divide-line">
          {issues.slice(0, 5).map((issue, index) => {
            const row = healthRowId(report?.findings ?? [], issue);
            return (
              <li key={issue.id} className={index >= 3 ? "max-lg:hidden" : undefined}>
                <a
                  href={toHash(row ? { page: "health", finding: row } : { page: "health", check: issue.check })}
                  className={`flex items-center gap-2 rounded px-1 py-1 text-[13px] hover:bg-sunken ${ROW}`}
                >
                  <span aria-hidden className={`size-2 shrink-0 rounded-full ${issue.severity === "error" ? "bg-danger" : "bg-warn"}`} />
                  <span className="sr-only">{issue.severity === "error" ? "Error:" : "Warning:"}</span>
                  <span title={issue.title} className="min-w-0 wrap-anywhere max-lg:line-clamp-2 lg:truncate">
                    {issue.title}
                  </span>
                </a>
              </li>
            );
          })}
        </ol>
      )}
      {issues.length > 3 && (
        <a href={toHash({ page: "health" })} className={`${LINK} w-fit text-xs lg:hidden`}>
          {issues.length - 3} more in Health
        </a>
      )}
      {issues.length > 5 && (
        <a href={toHash({ page: "health" })} className={`${LINK} w-fit text-xs max-lg:hidden`}>
          {issues.length - 5} more in Health
        </a>
      )}
      {report && issues.length === 0 && incidents.length === 0 && (
        <Line>
          {report.notes.length || error || reportIsOlder || integrationCoverageMissing
            ? "No priority issues in the available Taxis checks. Some evidence is missing or out of date."
            : "No priority issues found in the Taxis checks that ran."}
        </Line>
      )}
      {repairs.result === null && (
        <p aria-hidden className="text-[13px]">
          &nbsp;
        </p>
      )}
      {repairCount > 0 && (
        <Line>
          <a href={toHash({ page: "health" })} className={LINK}>
            {count(repairCount, "Home Assistant repair", "Home Assistant repairs")}
          </a>
        </Line>
      )}
      {repairs.result?.ok === false && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          Home Assistant Repairs could not be read.
          <Button tone="ghost" onClick={() => void repairs.refresh()} disabled={repairs.loading}>
            Retry Home Assistant Repairs
          </Button>
        </div>
      )}
      {news.map(
        ({ name, text }) =>
          text && (
            <Line key={name}>
              <a href={toHash({ page: "health", part: "background" })} className={LINK}>
                {name}
              </a>{" "}
              · {text}
            </Line>
          ),
      )}
      {motion === MOTION_LIGHT_UNREAD && (
        <p role="status" className="text-xs text-warn">
          {motion}
        </p>
      )}
      {status && (
        <div role="status" className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
          <span>{status}</span>
          {analysis?.ok && analysis.status === "ranked" && issues !== localIssues && (
            <span>
              {analysis.cached ? "Reused ranking from " : "Ranked at "}
              <time dateTime={analysis.rankedAt}>{new Date(analysis.rankedAt).toLocaleString()}</time>
            </span>
          )}
          {analysis?.ok && ["setup", "unpriced", "cap"].includes(analysis.status) && (
            <Button tone="ghost" onClick={() => go(AI_SETTINGS)}>
              Open AI settings
            </Button>
          )}
        </div>
      )}
    </section>
  );
}
