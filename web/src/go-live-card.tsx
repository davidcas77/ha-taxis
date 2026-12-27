import { useEffect, useState } from "react";
import type { HandoverRow } from "../../shared/handover.ts";
import { api } from "./api.ts";
import { liveSummary } from "./go-live-data.ts";
import { GO_LIVE, type Route } from "./route.ts";
import { Button, Card } from "./ui.tsx";

// Home's first card: how many of the automations Taxis made are running. Nothing
// when it has made none, or when that can't be read (the Go live page says why).
export function GoLiveCard({ go, fetchedAt }: { go: (route: Route) => void; fetchedAt: string }) {
  const [rows, setRows] = useState<HandoverRow[]>([]);
  useEffect(() => {
    let stale = false;
    void api.handover().then((response) => {
      if (!stale) setRows(response.ok ? response.rows : []);
    });
    return () => {
      stale = true;
    };
  }, [fetchedAt]);
  const { total, live, interrupted } = liveSummary(rows);
  if (!total) return null;
  return (
    <Card tone={interrupted ? "warn" : "accent"} className="flex flex-wrap items-center gap-3">
      <div className="min-w-0 flex-1">
        <h2 className={`text-base font-semibold ${interrupted ? "text-warn" : ""}`}>
          {interrupted ? "Automations: a switch was interrupted" : `Automations: ${live} of ${total} live`}
        </h2>
        <p className="text-[13px] text-muted">
          {interrupted
            ? "It stopped halfway. Open Go live and hand it back."
            : live === total
              ? "Every automation Taxis made is switched on."
              : "Live ones are switched on. The others do nothing yet."}
        </p>
      </div>
      <Button tone="primary" className="min-h-11" onClick={() => go(GO_LIVE)}>
        Go live
      </Button>
    </Card>
  );
}
