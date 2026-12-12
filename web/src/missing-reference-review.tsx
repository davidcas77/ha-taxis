import { useState } from "react";
import type { HealthFinding } from "../../shared/health.ts";
import { organizeEntityType } from "../../shared/organize.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { homeAssistantFindingPath } from "./health-findings.ts";
import { inspectReferenceCandidates, rulesUsingMissingReference, sameReferenceRead, type ReferenceCandidate } from "./missing-reference-review-data.ts";
import type { Route } from "./route.ts";
import { Button } from "./ui.tsx";

export type MissingReferenceEvidence = { reportRead: string | null; checking: boolean };

type Props = {
  h: Hierarchy;
  id: string;
  findings: readonly HealthFinding[];
  evidence: MissingReferenceEvidence;
  go: (route: Route) => void;
};

export function MissingReferenceReview(props: Props) {
  const [open, setOpen] = useState(false);
  return (
    <details className="min-w-0 rounded-lg border border-line bg-surface px-3 py-2 text-sm" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary className="cursor-pointer font-medium text-accent">Compare replacement options</summary>
      {open && <MissingReferenceComparison key={props.h.fetchedAt + ":" + props.evidence.reportRead + ":" + props.id} {...props} />}
    </details>
  );
}

export function MissingReferenceComparison({ h, id, findings, evidence, go }: Props) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const rules = rulesUsingMissingReference(findings, id);
  const sameRead = sameReferenceRead(h.fetchedAt, evidence.reportRead, evidence.checking);
  const original = Object.hasOwn(h.entities, id) ? h.entities[id] : undefined;
  const { candidates, ruleRoom, weakContact } =
    sameRead && !original ? inspectReferenceCandidates(h, id, rules) : { candidates: [], ruleRoom: undefined, weakContact: undefined };
  const exact = rules.length > 1 && rules.every((rule) => rule.rows.length > 0 && !rule.otherUses);
  const reporting = candidates.filter((candidate) => !candidate.warnings.length);
  const unconfirmed = candidates.filter((candidate) => candidate.warnings.length);
  const selected = exact ? reporting.find(({ entity }) => entity.entityId === selectedId) : undefined;
  const ingress = typeof window !== "undefined" && window.location.pathname.startsWith("/api/hassio_ingress/");

  return (
    <div className="mt-2 grid min-w-0 gap-3 text-xs">
      <div>
        <p className="wrap-anywhere">
          Reference in saved rules <code>{id}</code>
        </p>
        <p className="text-muted">
          Health found this ID in saved rules. The original device, integration and reason it went missing need confirmation.
          {ruleRoom && " The affected rules are assigned to " + ruleRoom.name + "."}
          {sameRead && !original && " The registry and current states did not return the original ID at this read."}
        </p>
      </div>
      <section aria-label="Affected rules and fields" className="grid gap-1">
        <h4 className="font-semibold">Affected rules and fields</h4>
        <ul className="grid gap-1" role="list">
          {rules.map(({ item, rows, otherUses, areaIds, otherMissingIds }) => {
            const entity = item.entityId && Object.hasOwn(h.entities, item.entityId) ? h.entities[item.entityId] : undefined;
            const path = ingress ? homeAssistantFindingPath(item) : null;
            return (
              <li key={item.kind + ":" + item.id} className="grid gap-1 rounded border border-line px-2 py-1.5">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <strong className="wrap-anywhere">{item.name}</strong>
                  <span className="capitalize text-muted">{item.kind}</span>
                  {sameRead && item.kind === "automation" && entity?.state === "off" && <span className="text-muted">Off at this read</span>}
                  {areaIds
                    .map((area) => h.areas[area]?.name)
                    .filter(Boolean)
                    .join(" · ") || null}
                </div>
                {rows.length > 0 && (
                  <ul className="grid gap-0.5 text-muted" role="list">
                    {rows.map(({ role, path }) => (
                      <li key={role + ":" + path}>{path}</li>
                    ))}
                  </ul>
                )}
                {otherUses && <p className="text-warn">Some references require manual inspection, such as template or unsupported fields.</p>}
                {otherMissingIds.length > 0 && (
                  <p className="wrap-anywhere text-muted">
                    Other missing references in this rule <code>{otherMissingIds.join(", ")}</code>
                  </p>
                )}
                {path && (
                  <a
                    className="w-fit text-accent hover:underline"
                    href={path}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={"Open " + item.name + " in Home Assistant"}
                  >
                    Open in Home Assistant
                  </a>
                )}
                {!path && entity && (
                  <button
                    type="button"
                    className="w-fit text-left text-accent hover:underline"
                    aria-label={"Inspect " + item.name + " in Taxis"}
                    onClick={() => go({ page: "organize", type: organizeEntityType(entity), id: entity.entityId })}
                  >
                    Inspect in Taxis
                  </button>
                )}
                {!path && !entity && <p className="text-muted">Find this item by name in Home Assistant.</p>}
              </li>
            );
          })}
        </ul>
        <p className="text-muted">Only items Health could read are shown.</p>
      </section>
      {original ? (
        <p role="status" className="text-warn">
          The original ID appears in the inventory now. Compare a fresh Health report with the current inventory before replacing it.
        </p>
      ) : !sameRead ? (
        <p role="status" className="text-warn">
          Refresh the Home Assistant inventory and Health so both show the same read before comparing replacements.
        </p>
      ) : (
        <>
          <p className="text-muted">
            Inventory read <time dateTime={h.fetchedAt}>{new Date(h.fetchedAt).toLocaleString()}</time>. The saved ID suggests a device type. The current
            inventory supplies the reported class and room. Verify the physical device in Home Assistant.
          </p>
          {!exact && (
            <p className="text-warn">Verify all references in Home Assistant before comparing changes. The report could not locate each saved field.</p>
          )}
          {reporting.length > 0 ? (
            <CandidateList
              title="Reporting options to verify"
              matches={reporting}
              h={h}
              go={go}
              select={exact ? setSelectedId : undefined}
              selectedId={selected?.entity.entityId}
            />
          ) : (
            <p className="text-muted">No reporting option has enough local evidence to compare. Check the intended device in Home Assistant.</p>
          )}
          {unconfirmed.length > 0 && <CandidateList title="Other evidence to check" matches={unconfirmed} h={h} go={go} />}
          {weakContact && (
            <CandidateList
              title="Weak clue from one shared word"
              description="The class and outage can help you find this device. One shared word leaves its connection to the missing reference unconfirmed."
              matches={[weakContact]}
              h={h}
              go={go}
            />
          )}
          {selected && (
            <section aria-label="Before and after review" className="grid gap-2 rounded-lg border border-line px-2 py-2">
              <h4 className="font-semibold">Before and after review</h4>
              <dl className="grid gap-1 wrap-anywhere">
                <div>
                  <dt className="font-medium">Before · saved reference</dt>
                  <dd>
                    <code>{id}</code>
                  </dd>
                </div>
                <div>
                  <dt className="font-medium">After · proposed reference</dt>
                  <dd>
                    <code>{selected.entity.entityId}</code>
                  </dd>
                </div>
              </dl>
              <ul className="grid gap-1" role="list">
                {rules.map(({ item, rows }) => (
                  <li className="wrap-anywhere" key={item.kind + ":" + item.id}>
                    <strong>{item.name}</strong> · {rows.map(({ path }) => path).join("; ")}
                  </li>
                ))}
              </ul>
              <p>
                Verify the physical device and its state changes. If it is the intended device, update only those fields in Home Assistant and leave the other
                trigger, condition and action settings as shown there.
              </p>
              <p>Test normal use, check each automation’s trace or script result, then rerun Health. Consider other references Health could not read.</p>
            </section>
          )}
          {!selected && (
            <p className="text-muted">
              If a similar device is offline, restore reporting and confirm what it measures before using it. The original source may have used a different
              integration.
            </p>
          )}
        </>
      )}
    </div>
  );
}

function CandidateList({
  title,
  description,
  matches,
  h,
  go,
  select,
  selectedId,
}: {
  title: string;
  description?: string;
  matches: readonly ReferenceCandidate[];
  h: Hierarchy;
  go: Props["go"];
  select?: (id: string) => void;
  selectedId?: string;
}) {
  return (
    <section aria-label={title} className="grid gap-1">
      <h4 className="font-semibold">{title}</h4>
      {description && <p className="text-muted">{description}</p>}
      <ul className="grid min-w-0 gap-1" role="list">
        {matches.slice(0, 4).map(({ entity, entry, type, roomMatch, sharedWords, warnings }) => (
          <li key={entity.entityId} className="grid min-w-0 gap-1 rounded border border-line px-2 py-1.5">
            <div className="wrap-anywhere">
              <strong>{entity.name}</strong> <code className="text-muted">{entity.entityId}</code>
            </div>
            <p className="wrap-anywhere text-muted">
              {[type, (entity.areaId && h.areas[entity.areaId]?.name) || "Room unknown", entry?.title || entity.platform, entity.state ?? "State unknown"].join(
                " · ",
              )}
            </p>
            <p className="wrap-anywhere text-muted">
              {[roomMatch && "Same room as the rules", sharedWords.length > 0 && "Shared name words · " + sharedWords.join(", ")].filter(Boolean).join(" · ")}
            </p>
            {warnings.length > 0 && <p className="text-warn">{warnings.join(" ")}</p>}
            <div className="flex flex-wrap items-center gap-1">
              <Button
                tone="ghost"
                onClick={() => go({ page: "organize", type: organizeEntityType(entity), id: entity.entityId })}
                aria-label={"Inspect " + entity.name}
              >
                Inspect entity
              </Button>
              {select && (
                <Button aria-pressed={selectedId === entity.entityId} onClick={() => select(entity.entityId)} aria-label={"Preview " + entity.name}>
                  Preview replacement
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      {matches.length > 4 && <p className="text-muted">{matches.length - 4} more matches in this read. Confirm identity in Home Assistant.</p>}
    </section>
  );
}
