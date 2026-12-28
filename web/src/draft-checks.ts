// What only the server can say about the draft changes waiting in Changes: a
// cover's class as the user set it, and what else each one starts.

import { useEffect, useState } from "react";

import type { InstalledDraftsResponse, PendingDraft } from "../../shared/automation-draft-api.ts";
import type { Change } from "../../shared/types.ts";
import { api } from "./api.ts";

export const hasDraft = (changes: readonly Change[]) => changes.some((c) => c.after.draft !== undefined);

/** By change id. Null without a draft in the list, and then nothing is asked. */
export async function readDraftChecks(
  changes: readonly Change[],
  read: () => Promise<InstalledDraftsResponse>,
): Promise<ReadonlyMap<number, PendingDraft> | null> {
  if (!hasDraft(changes)) return null;
  const response = await read();
  return new Map(response.ok ? response.pending.map((p) => [p.changeId, p]) : []);
}

/** Null while it loads or when it failed: then nothing was checked. */
export function useDraftChecks(changes: readonly Change[], version: string): (changeId: number) => PendingDraft | null {
  // Kept with the list it answers for: a replaced change keeps its id.
  const [checks, setChecks] = useState<{ version: string; byId: ReadonlyMap<number, PendingDraft> } | null>(null);
  const wanted = hasDraft(changes);
  useEffect(() => {
    let current = true;
    void readDraftChecks(changes, () => api.automationDrafts()).then((byId) => {
      if (current && byId) setChecks({ version, byId });
    });
    return () => {
      current = false;
    };
  }, [version, wanted]);
  return (changeId) => (checks?.version === version ? (checks.byId.get(changeId) ?? null) : null);
}
