// The requests and answers of /api/automation-drafts (docs/design/automation-drafts.md).

import type { AutomationDraft, DraftWords } from "./automation-drafts.ts";
import type { ChangeInput } from "./types.ts";

export const DRAFT_DESCRIPTION_MAX = 500;
export const DRAFT_ROOMS_MAX = 3;
export const DRAFT_ENTITIES_MAX = 120;

// POST /api/automation-drafts/context
export type DraftContextRequest = { description: string; areaIds: string[] };
export type DraftContextResponse =
  | {
      ok: true;
      // Exactly what goes to the provider.
      system: string;
      content: string;
      sent: number;
      leftOut: number;
      fingerprint: string;
      aiReady: boolean;
    }
  | { ok: false; error: string };

export type DraftWarnings = {
  // Switched-on automations that control the same things, by name.
  alsoControlled: string[];
  // Switched-on automations the draft's actions start.
  starts: string[];
  // Switched-off automations that would close a loop.
  loopWhenOn: string[];
  // How many automations could not be read.
  unreadable: number;
  // Entities the draft uses that are unavailable or unknown now.
  unavailable: { entityId: string; name: string }[];
  numericRecovery: boolean;
};

// POST /api/automation-drafts. 409 ({ ok: false }) when the fingerprint differs.
export type DraftRequest = DraftContextRequest & { fingerprint: string };
export type DraftResponse =
  | { ok: true; status: "setup" | "unpriced" | "cap" | "limited" }
  | { ok: true; status: "unavailable"; reason: string }
  | { ok: true; status: "refused"; by: "model" | "taxis"; reason: string }
  | {
      ok: true;
      status: "drafted";
      automationId: string;
      draft: AutomationDraft;
      words: DraftWords;
      // For POST /api/changes; nothing has been added.
      change: ChangeInput;
      warnings: DraftWarnings;
    }
  | { ok: false; error: string };

// GET /api/automation-drafts
export type InstalledDraftItem = { id: string; entityId: string; name: string; state: "on" | "off" | "unavailable" } & (
  | {
      kind: "untouched";
      draft: AutomationDraft;
      words: DraftWords;
      // The hash to send as `expected` when switching it.
      expected: string;
      // Null: the other automations couldn't be read.
      starts: string[] | null;
    }
  | { kind: "edited" }
  | { kind: "unreadable" }
);
// A draft change waiting in Changes.
export type PendingDraft = {
  changeId: number;
  automationId: string;
  words: DraftWords;
  // Null: the other automations couldn't be read.
  starts: string[] | null;
  alsoControlled: string[] | null;
};
export type InstalledDraftsResponse = { ok: true; drafts: InstalledDraftItem[]; pending: PendingDraft[] } | { ok: false; error: string };
