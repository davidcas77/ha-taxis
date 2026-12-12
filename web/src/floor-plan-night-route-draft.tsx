import { useState } from "react";
import type { NightRouteDraft, NightRouteDraftResponse } from "../../shared/night-route-draft.ts";
import { api } from "./api.ts";
import type { NightRoutePolicy } from "./floor-plan-night-route-yaml.ts";
import { evaluateNightRoute, nightRouteCases, type RuleCoverage } from "./floor-plan-shadow.ts";
import { Button } from "./ui.tsx";

const messages = {
  setup: "Configure a Strong planning model and any required provider credentials in Settings.",
  unpriced: "Add pricing for the Strong model in AI settings to enable drafting.",
  cap: "The remaining AI budget does not cover this draft.",
  limited: "Another draft is in progress or was requested recently. Try again in a minute.",
  unavailable: "The provider did not return a usable draft. The local shadow test is still available.",
};

export function NightRouteDraftPanel({
  status,
  expiresAt,
  coverage,
  links,
  linked,
  entityName,
  policy,
  adopt,
}: {
  status: "file" | "current";
  expiresAt: number | null;
  coverage: Exclude<RuleCoverage, "unchecked">;
  links: { contact?: string; strip?: string; motion?: string; illuminance?: string };
  linked: boolean;
  entityName: (id: string) => string;
  policy: NightRoutePolicy;
  adopt: (draft: NightRouteDraft) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [response, setResponse] = useState<NightRouteDraftResponse | null>(null);
  const stale = () => expiresAt !== null && Date.now() >= expiresAt;
  const makeDraft = async () => {
    if (busy || stale()) return;
    setBusy(true);
    setResponse(null);
    const outcome = await api.nightRouteDraft({
      source: status === "current" ? "revision checked" : "file import",
      coverage: coverage === "unknown" ? "incomplete" : coverage,
      motionLinked: Boolean(links.motion),
      illuminanceLinked: Boolean(links.illuminance),
    });
    if (!stale()) setResponse(outcome);
    setBusy(false);
  };
  const draft = response?.ok && response.status === "drafted" ? response.draft : null;
  const target = links.strip ? entityName(links.strip) : "the selected strip";
  const contact = links.contact ? entityName(links.contact) : "entry contact";
  const motion = links.motion ? entityName(links.motion) : "unlinked motion";
  const lightLevel = links.illuminance ? entityName(links.illuminance) : "unlinked illuminance";
  const draftCoverage = draft?.strategy === "verify coverage" && coverage === "none reported" ? "unknown" : coverage;
  return (
    <details className="rounded-md border border-line p-2.5">
      <summary className="cursor-pointer text-xs font-medium">Optional AI draft</summary>
      <p className="my-2 text-xs text-muted">
        The Strong model receives the plan source type, rule coverage category, and whether motion and illuminance are linked. The room names, entities, drawing
        and sensor values stay in Taxis.
      </p>
      <Button disabled={busy || stale()} onClick={() => void makeDraft()}>
        {busy ? "Drafting…" : "Draft with AI"}
      </Button>
      {response && !draft && (
        <p role="status" className="mt-2 text-xs text-muted">
          {response.ok ? (response.status === "drafted" ? "" : messages[response.status]) : response.error}
        </p>
      )}
      {draft && !stale() && (
        <div className="mt-3 grid gap-2 text-xs">
          <h3 className="font-semibold">
            {draft.strategy === "compare existing rule"
              ? "Compare the existing rule"
              : draft.strategy === "verify coverage"
                ? "Verify coverage first"
                : "Simulate a revised candidate"}
          </h3>
          <p>
            Simulate turning on {target} when {contact} has opened in the last {draft.windowSeconds} seconds, {motion} detects motion, and {lightLevel} reads
            below {draft.luxThreshold} lx at night. This keeps your current door policy, pause helper and main light check.
          </p>
          {draft.strategy === "simulate candidate" && coverage === "none reported" && linked && (
            <Button onClick={() => adopt(draft)}>Use suggested thresholds</Button>
          )}
          <ul className="grid gap-2">
            {draft.tests.map((test) => {
              const { label, input } = nightRouteCases[test];
              const base = evaluateNightRoute(status, linked, coverage, input, policy);
              const proposed = evaluateNightRoute(status, linked, draftCoverage, input, {
                ...policy,
                windowSeconds: draft.windowSeconds,
                luxThreshold: draft.luxThreshold,
              });
              return (
                <li key={test} className="rounded-md border border-line p-2">
                  <strong>{label}</strong>
                  {input.lux !== null && (
                    <span className="text-muted">
                      {" "}
                      · {input.elapsedSeconds} s, {input.lux} lx simulated
                    </span>
                  )}
                  <p className="mt-1">
                    Current shadow case — {base.result}. {base.reason}
                  </p>
                  <p className="mt-1">
                    Draft shadow case — {proposed.result}. {proposed.reason}
                  </p>
                </li>
              );
            })}
          </ul>
        </div>
      )}
    </details>
  );
}
