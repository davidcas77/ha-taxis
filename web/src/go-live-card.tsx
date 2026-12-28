import { useEffect, useState } from "react";
import type { HandoverRow } from "../../shared/handover.ts";
import { api } from "./api.ts";
import { liveSummary } from "./go-live-data.ts";
import { GO_LIVE, type Route } from "./route.ts";
import { Button, Card } from "./ui.tsx";

// The Overview's Go live card: how many of the automations Taxis made are running. Nothing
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
    <Card tone={interrupted ? "warn" : undefined} className="flex flex-wrap items-center gap-x-3 gap-y-2 p-3!">
      <div className="min-w-0 flex-1">
        <h2 className={`text-sm font-semibold ${interrupted ? "text-warn" : ""}`}>
          {interrupted ? "Automations: a switch was interrupted" : `${live} of ${total} live`}
        </h2>
        <p className="text-xs text-muted">{interrupted ? "It stopped halfway. Open Go live and hand it back." : "Taxis automations"}</p>
      </div>
      <Button tone={live === total && !interrupted ? "plain" : "primary"} className="max-lg:min-h-11" onClick={() => go(GO_LIVE)}>
        Go live
      </Button>
    </Card>
  );
}
