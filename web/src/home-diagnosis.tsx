import { ArrowRight, HeartPulse } from "lucide-react";
import { useMemo } from "react";
import { HEALTH_CHECK_LABEL } from "../../shared/health.ts";
import { groupHomeHealth, homeDiagnosisLinks, orderHomeDiagnosis } from "../../shared/home-analysis.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { homeAssistantFindingPath } from "./health-findings.ts";
import { HealthRepairsPanel, useHealthRepairs } from "./health-repairs.tsx";
import { useHealth } from "./health-provider.tsx";
import { SeverityBadge } from "./health-severity.tsx";
import { homeAnalysisStatus, useHomeAnalysis } from "./home-analysis.tsx";
import { HomeInvestigationCard } from "./home-investigation.tsx";
import { HomeMotionLightStatus } from "./home-motion-light.tsx";
import { HomeObserverStatus } from "./home-observer.tsx";
import { IntegrationIncidentCard } from "./integration-incident.tsx";
import { homeHealthWithoutIncidentDuplicates, integrationIncidents } from "./integration-incidents.ts";
import { MissingReferenceReview } from "./missing-reference-review.tsx";
import { AI_SETTINGS } from "./route.ts";
import type { Route } from "./state.tsx";
import { Button, Section } from "./ui.tsx";

export function HomeDiagnosis({ h, go }: { h: Hierarchy; go: (route: Route) => void }) {
  const { report, loading, error, refresh } = useHealth();
  const repairs = useHealthRepairs();
  const ingress = typeof window !== "undefined" && window.location.pathname.startsWith("/api/hassio_ingress/");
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
  return (
    <Section
      id="home-health"
      title={
        <span className="inline-flex items-center gap-1.5">
          <HeartPulse className="size-4 text-accent" aria-hidden /> What needs attention
        </span>
      }
      description={
        report && (
          <>
            Home Assistant read <time dateTime={report.readAt}>{new Date(report.readAt).toLocaleString()}</time>
          </>
        )
      }
      actions={
        <Button tone="ghost" onClick={() => go({ page: "health" })}>
          Open Health <ArrowRight className="size-4" aria-hidden />
        </Button>
      }
    >
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 rounded-lg border border-warn/40 bg-warn-soft px-3 py-2 text-sm text-warn">
          {report ? "Showing the last Health report. The latest check failed." : "Health checks could not be read."}
          <Button onClick={() => void refresh()} disabled={loading}>
            Retry Health
          </Button>
        </div>
      )}
      {!error && (loading || !report) && (
        <p role="status" className="text-sm text-muted">
          {report ? "Updating the diagnosis…" : "Reading Health checks…"}
        </p>
      )}
      {reportIsOlder && !error && !loading && (
        <p role="status" className="text-sm text-warn">
          The Health report predates the room inventory. Refresh Health to compare them.
        </p>
      )}
      {incidents.length > 0 && (
        <section aria-label="Integration issues" className="grid gap-2">
          {inventoryIsOlder && (
            <p className="text-xs text-warn">Integration evidence uses an earlier Home Assistant read. Use Refresh to update the home inventory.</p>
          )}
          <IntegrationIncidentCard incident={incidents[0]} h={h} go={go} />
          {incidents.length > 1 && (
            <details className="rounded-lg border border-line bg-surface px-3 py-2 text-xs">
              <summary className="cursor-pointer font-medium">More integration issues ({incidents.length - 1})</summary>
              <div className="mt-2 grid gap-2">
                {incidents.slice(1).map((incident) => (
                  <IntegrationIncidentCard key={incident.entry.id} incident={incident} h={h} go={go} />
                ))}
              </div>
            </details>
          )}
        </section>
      )}
      <HomeInvestigationCard go={go} healthReadAt={healthReadAt} />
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
      {report && issues.length === 0 && incidents.length === 0 && (
        <p className="rounded-lg border border-line bg-surface px-4 py-3 text-sm">
          {report.notes.length || error || reportIsOlder || integrationCoverageMissing
            ? "No priority issues in the available Taxis checks. Some evidence is missing or out of date."
            : "No priority issues found in the Taxis checks that ran."}
        </p>
      )}
      {issues.length > 0 && (
        <ol className="grid gap-3 lg:grid-cols-3">
          {issues.slice(0, 3).map((issue) => {
            const subjects = [...new Set(issue.findings.flatMap(({ item }) => (item ? [item.name] : [])))];
            const links = homeDiagnosisLinks(h, issue);
            const automation = issue.findings.find(
              ({ item }) => item?.kind === "automation" && item.entityId && Object.hasOwn(h.entities, item.entityId),
            )?.item;
            const helper = issue.check === "groups" ? links.helpers.find((id) => issue.findings.some(({ entity }) => entity === id)) : null;
            const missing = issue.missingEntity;
            return (
              <li key={issue.id} className="flex min-w-0 flex-col gap-2 rounded-lg border border-line bg-surface p-3 sm:p-4">
                <div className="flex flex-wrap items-center gap-2">
                  <SeverityBadge severity={issue.severity} />
                  <span className="text-xs text-muted">{HEALTH_CHECK_LABEL[issue.check]}</span>
                </div>
                <h3 className="wrap-anywhere text-sm font-semibold">{issue.title}</h3>
                {!issue.missingEntity && subjects.length > 0 && (
                  <p className="wrap-anywhere text-xs text-muted">
                    {subjects.slice(0, 2).join(" · ")}
                    {subjects.length > 2 && ` · +${subjects.length - 2} more`}
                  </p>
                )}
                <p className="wrap-anywhere text-sm">{issue.next}</p>
                <details className="min-w-0 text-xs">
                  <summary className="cursor-pointer rounded text-accent">Show evidence</summary>
                  {issue.missingEntity && <code className="mt-2 block wrap-anywhere text-muted">{issue.missingEntity}</code>}
                  <ul className="mt-2 grid gap-2">
                    {issue.findings.map((finding) => {
                      const item = finding.item;
                      const path = ingress && item ? homeAssistantFindingPath(item) : null;
                      return (
                        <li key={finding.id} className="wrap-anywhere border-l border-line pl-2">
                          {path && item ? (
                            <a className="mb-1 block font-medium text-accent hover:underline" href={path} target="_blank" rel="noreferrer">
                              {item.name}
                            </a>
                          ) : item?.entityId && Object.hasOwn(h.entities, item.entityId) && item.kind === "automation" ? (
                            <button
                              type="button"
                              onClick={() => go({ page: "organize", type: "automations", id: item.entityId })}
                              className="mb-1 block text-left font-medium text-accent hover:underline"
                            >
                              {item.name}
                            </button>
                          ) : (
                            item && <span className="mb-1 block font-medium">{item.name}</span>
                          )}
                          {finding.detail || finding.title}
                        </li>
                      );
                    })}
                    {links.areas.length > 0 && (
                      <li className="flex flex-wrap items-baseline gap-2">
                        <span className="text-muted">Rooms</span>
                        {links.areas.slice(0, 5).map((id) => (
                          <button
                            key={id}
                            type="button"
                            className="wrap-anywhere text-left font-medium text-accent hover:underline"
                            onClick={() => go({ page: "guide", areaId: id })}
                          >
                            {h.areas[id].name}
                          </button>
                        ))}
                        {links.areas.length > 5 && <span className="text-muted">+{links.areas.length - 5} more</span>}
                      </li>
                    )}
                    {links.helpers.length > 0 && (
                      <li className="flex flex-wrap items-baseline gap-2">
                        <span className="text-muted">Affected helpers</span>
                        {links.helpers.slice(0, 5).map((id) => (
                          <button
                            key={id}
                            type="button"
                            className="wrap-anywhere text-left font-medium text-accent hover:underline"
                            onClick={() => go({ page: "organize", type: "helpers", id })}
                          >
                            {h.entities[id].name}
                          </button>
                        ))}
                        {links.helpers.length > 5 && <span className="text-muted">+{links.helpers.length - 5} more</span>}
                      </li>
                    )}
                  </ul>
                </details>
                {missing && issue.findings.length > 1 && issue.findings.some(({ referenceReview }) => referenceReview?.[missing]) && (
                  <MissingReferenceReview
                    h={h}
                    id={missing}
                    findings={report?.findings ?? issue.findings}
                    evidence={{ reportRead: report?.readAt ?? null, checking: loading || Boolean(error) }}
                    go={go}
                  />
                )}
                <div className="mt-auto flex flex-wrap items-center gap-1 pt-1">
                  {automation && (
                    <Button onClick={() => go({ page: "organize", type: "automations", id: automation.entityId })}>
                      Review automation <ArrowRight className="size-4" aria-hidden />
                    </Button>
                  )}
                  {helper && !automation && (
                    <Button onClick={() => go({ page: "organize", type: "helpers", id: helper })}>
                      Review helper <ArrowRight className="size-4" aria-hidden />
                    </Button>
                  )}
                  <Button tone={automation || helper ? "ghost" : "plain"} onClick={() => go({ page: "health", check: issue.check })}>
                    {automation || helper ? "Open in Health" : issue.missingEntity ? "Review missing reference" : "Review finding"}
                    {!automation && !helper && <ArrowRight className="size-4" aria-hidden />}
                  </Button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
      <HomeObserverStatus go={go} />
      <HomeMotionLightStatus h={h} go={go} />
      <HealthRepairsPanel result={repairs.result} loading={repairs.loading} />
      {repairs.result?.ok === false && (
        <div>
          <Button tone="ghost" onClick={() => void repairs.refresh()} disabled={repairs.loading}>
            Retry Home Assistant Repairs
          </Button>
        </div>
      )}
      {report && (
        <details className="rounded-lg border border-line bg-surface px-3 py-2 text-xs">
          <summary className="cursor-pointer font-medium">
            Health coverage
            {(report.notes.length > 0 || integrationCoverageMissing) && <span className="ml-2 text-warn">Some evidence could not be checked</span>}
          </summary>
          <div className="mt-2 grid gap-2 text-muted">
            <p>
              Scan included {report.checked.entities.toLocaleString()} entity records, {report.checked.automations.toLocaleString()} automations,{" "}
              {report.checked.scripts.toLocaleString()} scripts, {report.checked.scenes.toLocaleString()} scenes and{" "}
              {report.checked.dashboards.toLocaleString()} dashboards.
            </p>
            {integrationCoverageMissing && (
              <p>
                {Object.keys(h.configEntries).length === 0
                  ? "Home Assistant returned no integration status entries."
                  : `Home Assistant did not provide status for ${missingEntryCount} linked integration ${missingEntryCount === 1 ? "entry" : "entries"}.`}
              </p>
            )}
            {report.notes.length > 0 && (
              <ul className="list-disc space-y-1 pl-4">
                {report.notes.map((note) => (
                  <li key={note}>{note}</li>
                ))}
              </ul>
            )}
            <p>This scan checks configuration and reporting state. Run decisions require Home Assistant trace evidence.</p>
            <Button className="justify-self-start" onClick={() => void refresh()} disabled={loading}>
              Refresh Health
            </Button>
          </div>
        </details>
      )}
    </Section>
  );
}
