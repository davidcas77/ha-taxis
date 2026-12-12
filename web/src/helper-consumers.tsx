import { useState } from "react";
import type { HelperConsumersResponse, HelperRuleStatus } from "../../shared/helper-consumers.ts";
import { api } from "./api.ts";
import { latestRequest } from "./latest-request.ts";
import type { Route } from "./route.ts";
import { Button } from "./ui.tsx";

const STATUS: Record<HelperRuleStatus, string> = {
  enabled: "Enabled",
  off: "Off",
  disabled: "Disabled",
  unavailable: "Unavailable",
  unknown: "State unknown",
  running: "Running",
  idle: "Idle",
};

export function HelperConsumers({ entityId, go }: { entityId: string; go: (route: Route) => void }) {
  const [result, setResult] = useState<HelperConsumersResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [request] = useState(latestRequest);
  const check = (refresh: boolean) => request(() => api.helperConsumers(entityId, refresh), setResult, setLoading);
  return (
    <div className="grid gap-1.5 border-t border-line pt-2">
      <Button className="justify-self-start" onClick={() => void check(result !== null)} disabled={loading}>
        {loading ? "Checking related rules…" : result ? "Refresh related automations and scripts" : "Check related automations and scripts"}
      </Button>
      <p className="text-muted">
        Looks for this exact ID in readable configuration. Indirect uses and templates that compute IDs may be missed. A reference does not show whether a rule
        ran.
      </p>
      {loading && (
        <p role="status" className="text-muted">
          Reading configurations…
        </p>
      )}
      {result?.ok === false && !loading && (
        <p role="alert" className="text-warn">
          {result.error}
        </p>
      )}
      {result?.ok && !loading && (
        <>
          <p role="status" className="text-muted">
            {result.scanned ? `${result.scanned} readable configurations checked` : "No readable automation or script configurations"}
            {result.unreadable > 0 && ` · ${result.unreadable} unavailable to scan`}
            {" · "}
            <time dateTime={result.checkedAt}>{new Date(result.checkedAt).toLocaleString()}</time>
          </p>
          {result.scanned > 0 && !result.matched && <p>No exact references found in the configurations checked.</p>}
          {result.matched > result.rules.length && (
            <p>
              Showing {result.rules.length} of {result.matched} matches.
            </p>
          )}
          {result.rules.length > 0 && (
            <ul aria-label="Related automations and scripts" className="grid gap-1.5">
              {result.rules.map((rule) => (
                <li key={rule.entityId} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                  <button
                    className="wrap-anywhere text-left font-medium text-accent hover:underline"
                    type="button"
                    onClick={() => go({ page: "organize", type: rule.kind === "automation" ? "automations" : "entities", id: rule.entityId })}
                  >
                    {rule.name}
                  </button>
                  <span className="text-muted">
                    {rule.kind === "automation" ? "Automation" : "Script"} · {STATUS[rule.status]}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}
