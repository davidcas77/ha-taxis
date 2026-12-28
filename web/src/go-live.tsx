import { Check, X } from "lucide-react";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { handoverKey, type HandoverActionResponse, type HandoverRow } from "../../shared/handover.ts";
import { recipeChangeInputs, RECIPE_LABEL } from "../../shared/recipes.ts";
import type { Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";
import {
  answerLost,
  bothOn,
  defaultStandDown,
  factLine,
  groupRows,
  installable,
  installFact,
  jobName,
  LOST,
  nameList,
  offered,
  roomName,
  sameJobOn,
} from "./go-live-data.ts";
import { useRecipeCells } from "./recipes.tsx";
import { RECIPES, type Route } from "./route.ts";
import { useTaxis } from "./state.tsx";
import { Button, Card, ConfirmPanel, EmptyState, PageHeader, Section } from "./ui.tsx";

// "Go live" (docs/design/go-live.md): hand a room over from the owner's own
// automations to the one Taxis made, and back. One row is open at a time.

type Action = "go-live" | "hand-back";
type Panel = { id: string; action: Action } & (
  | { view: "checking" }
  | { view: "failed"; error: string }
  | { view: "review" | "working"; picked: string[]; notice?: string }
  | { view: "confirm" }
  | { view: "result"; result: HandoverActionResponse }
);

const openerId = (automationId: string) => `go-live-open-${automationId}`;

// `focusId` opens that row's review or confirmation, as its own button would.
export function GoLivePanel({ h, go, focusId = null }: { h: Hierarchy; go: (r: Route) => void; focusId?: string | null }) {
  const [rows, setRows] = useState<HandoverRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<Panel | null>(null);
  // A newer choice makes an answer that is still on its way stale.
  const turn = useRef(0);
  const busy = panel?.view === "working";
  // While a switch is under way the rows stay as they were, so the open panel stays put.
  const switching = useRef(false);

  const load = useCallback(async (refresh = false) => {
    const response = await api.handover(refresh);
    if (switching.current) return response;
    if (response.ok) setRows(response.rows);
    setError(response.ok ? null : response.error);
    return response;
  }, []);
  useEffect(() => {
    void load();
  }, [load, h.fetchedAt]);

  const review = async (id: string, notice?: string) => {
    const mine = ++turn.current;
    setPanel({ id, action: "go-live", view: "checking" });
    const response = await load(true);
    if (mine !== turn.current) return;
    if (!response.ok) return setPanel({ id, action: "go-live", view: "failed", error: response.error });
    const row = response.rows.find((r) => r.automationId === id);
    setPanel({ id, action: "go-live", view: "review", picked: row ? defaultStandDown(row) : [], notice });
  };

  const finish = async (id: string, action: Action, result: HandoverActionResponse) => {
    const lost = answerLost(result);
    setPanel({ id, action, view: "result", result: lost ? { ok: false, error: LOST } : result });
    // Give a switch that is still going on a moment before reading again.
    if (lost) setTimeout(() => void load(true), 5000);
    else await load();
  };

  const switchOver = async (row: HandoverRow, picked: string[]) => {
    const id = row.automationId;
    turn.current++;
    setPanel({ id, action: "go-live", view: "working", picked });
    switching.current = true;
    const result = await api.goLive(id, picked, row.token);
    switching.current = false;
    // Refused before anything was switched: read again and show what is true now.
    if (!result.ok && !result.steps?.length && !answerLost(result)) return review(id, result.error);
    await finish(id, "go-live", result);
  };

  const handBack = async (row: HandoverRow) => {
    const id = row.automationId;
    turn.current++;
    setPanel({ id, action: "hand-back", view: "working", picked: [] });
    switching.current = true;
    const result = await api.handBack(id);
    switching.current = false;
    await finish(id, "hand-back", result);
  };

  const ask = (id: string) => {
    turn.current++;
    setPanel({ id, action: "hand-back", view: "confirm" });
  };

  const asked = useRef<string | null>(null);
  useEffect(() => {
    if (!rows || asked.current === focusId) return;
    const row = rows.find((r) => r.automationId === focusId);
    // Asked for during a switch: opened once it is over.
    if (row && busy) return;
    asked.current = focusId;
    if (!row) return;
    if (row.status === "ready" || bothOn(row)) void review(row.automationId);
    else if (row.status !== "blocked") ask(row.automationId);
  });

  const close = () => {
    if (!panel || busy) return;
    turn.current++;
    setPanel(null);
    const id = openerId(panel.id);
    requestAnimationFrame(() => document.getElementById(id)?.focus());
  };

  const open = (row: HandoverRow | undefined) =>
    panel && (
      <OpenPanel panel={panel} row={row} close={close} busy={busy}>
        {row && (panel.view === "review" || (panel.view === "working" && panel.action === "go-live")) && (
          <Review
            row={row}
            picked={panel.picked}
            notice={panel.notice}
            busy={busy}
            pick={(picked) => setPanel({ ...panel, picked })}
            confirm={() => void switchOver(row, panel.picked)}
            cancel={close}
          />
        )}
        {row && panel.view === "confirm" && (
          <div className="[&_button]:min-h-11">
            <ConfirmPanel yes="Hand back" onYes={() => void handBack(row)} onNo={close}>
              “{row.name}” goes off.{" "}
              {row.handedOver?.stoodDown.length ? `These come on again: ${nameList(row.handedOver.stoodDown)}.` : "Nothing else comes on again."}
            </ConfirmPanel>
          </div>
        )}
        {panel.view === "working" && panel.action === "hand-back" && <p className="text-[13px] text-muted">Handing back…</p>}
        {panel.view === "failed" && (
          <>
            <p role="alert" className="text-[13px] text-danger">
              {panel.error}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button className="min-h-11" onClick={() => void review(panel.id)}>
                Try again
              </Button>
              <Button className="min-h-11" tone="ghost" onClick={close}>
                Close
              </Button>
            </div>
          </>
        )}
        {panel.view === "result" && <Result action={panel.action} result={panel.result} row={row} handBack={() => ask(panel.id)} close={close} />}
      </OpenPanel>
    );

  const groups = rows ? groupRows(rows) : [];
  const orphan = panel && rows && !rows.some((r) => r.automationId === panel.id);

  return (
    <>
      <div className="flex flex-col gap-1">
        <PageHeader title="Go live" />
        <p className="text-[13px] text-muted">Switch a room from your own automations to the one Taxis made, or hand it back.</p>
      </div>
      {error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-[13px] text-danger">
          {error}
          <Button className="min-h-11" disabled={busy} onClick={() => void load(true)}>
            Try again
          </Button>
        </div>
      )}
      {!rows && !error && (
        <p role="status" className="text-[13px] text-muted">
          Reading your automations…
        </p>
      )}
      {/* Always there, so that progress and results are read out. */}
      <p role="status" aria-live="polite" className="sr-only">
        {panel &&
          panelTitle(
            panel,
            rows?.find((r) => r.automationId === panel.id),
          )}
      </p>
      {orphan && open(undefined)}
      {groups.map((group) => (
        <Section key={group.key} id={`go-live-${group.key}`} title={group.title}>
          <ul className="flex flex-col gap-2">
            {group.rows.map((row) => {
              const expanded = panel?.id === row.automationId;
              const handing = group.key === "live" || group.key === "interrupted";
              const label = handing ? "Hand back" : group.key === "both" ? "Resolve" : "Review";
              return (
                <li key={row.automationId}>
                  <Card tone={group.key === "interrupted" || group.key === "both" ? "warn" : undefined} className="flex flex-col gap-3">
                    <div className="flex flex-wrap items-center gap-3">
                      <div className="min-w-[12rem] flex-1 wrap-anywhere">
                        <h3 className="text-sm font-semibold">{roomName(row)}</h3>
                        <p className="text-[13px]">{jobName(row)}</p>
                        <p className={`text-xs ${group.key === "live" || group.key === "ready" ? "text-muted" : "text-warn"}`}>{factLine(row)}</p>
                        {group.key === "live" &&
                          row.warnings.map((warning) => (
                            <p key={warning} className="text-xs text-warn">
                              {warning}
                            </p>
                          ))}
                      </div>
                      {group.key !== "blocked" && (
                        <Button
                          id={openerId(row.automationId)}
                          className="min-h-11 min-w-24"
                          tone={handing ? "plain" : "primary"}
                          disabled={busy}
                          aria-expanded={expanded}
                          aria-label={`${label}: ${roomName(row)}, ${jobName(row)}`}
                          onClick={() => (expanded ? close() : handing ? ask(row.automationId) : void review(row.automationId))}
                        >
                          {label}
                        </Button>
                      )}
                    </div>
                    {expanded && open(row)}
                  </Card>
                </li>
              );
            })}
          </ul>
        </Section>
      ))}
      <ReadyToInstall h={h} go={go} busy={busy} empty={rows?.length === 0} />
    </>
  );
}

function resultTitle(room: string, action: Action, result: HandoverActionResponse): string {
  if (result.ok) return action === "go-live" ? `${room} is live` : `${room} is handed back`;
  if (result.done) return `${room} is handed back, but check this`;
  return result.error === LOST ? `${room}: check this` : `${room}: that didn't work`;
}

function panelTitle(panel: Panel, row?: HandoverRow): string {
  const room = row ? roomName(row) : "This room";
  return {
    checking: `Checking ${room}…`,
    failed: `${room} couldn't be checked`,
    review: row && bothOn(row) ? `${room}: Taxis is already on` : `Switch ${room} over`,
    working: panel.action === "go-live" ? `Switching ${room} over…` : `Handing ${room} back…`,
    confirm: `Hand back ${room}?`,
    result: panel.view === "result" ? resultTitle(room, panel.action, panel.result) : "",
  }[panel.view];
}

// Below its row. It scrolls into view and takes the cursor each time it changes.
function OpenPanel({ panel, row, close, busy, children }: { panel: Panel; row?: HandoverRow; close: () => void; busy: boolean; children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    box.current?.scrollIntoView({ block: "nearest" });
    heading.current?.focus({ preventScroll: true });
  }, [panel.view]);
  const title = panelTitle(panel, row);
  return (
    <div
      ref={box}
      className="flex min-w-0 scroll-my-3 flex-col gap-3 border-t border-line pt-3 wrap-anywhere"
      onKeyDown={(event) => {
        if (event.key !== "Escape" || busy) return;
        event.stopPropagation();
        close();
      }}
    >
      <h4 ref={heading} tabIndex={-1} className="text-base font-semibold">
        {title}
      </h4>
      {children}
    </div>
  );
}

function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 text-[13px]">
      <h5 className="font-semibold">{title}</h5>
      {children}
    </div>
  );
}

function Review({
  row,
  picked,
  notice,
  busy,
  pick,
  confirm,
  cancel,
}: {
  row: HandoverRow;
  picked: string[];
  notice?: string;
  busy: boolean;
  pick: (picked: string[]) => void;
  confirm: () => void;
  cancel: () => void;
}) {
  const conflict = bothOn(row);
  const again = notice && (
    <p role="alert" className="text-[13px] text-warn">
      {notice} This is how things are now.
    </p>
  );
  if (row.status !== "ready" && !conflict)
    return (
      <>
        {again}
        <p className="text-[13px]">There is nothing to switch over now.</p>
        <Button className="min-h-11 self-start" onClick={cancel}>
          Close
        </Button>
      </>
    );
  const choices = offered(row);
  const stays = row.others.filter((o) => o.match === "button" && o.state === "on");
  const idle = row.others.filter((o) => o.state !== "on");
  const chosen = choices.filter((o) => picked.includes(handoverKey(o)));
  const unused = [...new Map(chosen.flatMap((o) => o.alsoUses).map((ref) => [ref.entityId, ref])).values()];
  const double = sameJobOn(row).filter((o) => !picked.includes(handoverKey(o)));
  return (
    <>
      {again}
      <Part title={conflict ? "Taxis is already on" : "Taxis takes over"}>
        <p>{row.name}</p>
        {row.outputs.length > 0 && <p className="text-muted">It controls: {nameList(row.outputs)}.</p>}
      </Part>
      <Part title="Switched off">
        {choices.map((o) => {
          const key = handoverKey(o);
          return (
            <label key={key} className="flex min-h-11 items-start gap-3 py-1.5">
              <input
                type="checkbox"
                className="mt-0.5 size-5 shrink-0"
                checked={picked.includes(key)}
                disabled={busy}
                onChange={(event) => pick(event.target.checked ? [...picked, key] : picked.filter((x) => x !== key))}
              />
              <span className="min-w-0">
                <span className="block">{o.name}</span>
                {o.match === "unsure" && <span className="block text-xs text-muted">Taxis can't tell whether this does the same job.</span>}
                {o.alsoControls.length > 0 && (
                  <span className="block text-xs text-warn">Also controls {nameList(o.alsoControls)}, which will no longer be automated by it.</span>
                )}
              </span>
            </label>
          );
        })}
        {idle.map((o) => (
          <p key={o.entityId} className="text-muted">
            {o.name}: {o.state === "off" ? "already off" : "not running"}
          </p>
        ))}
        {stays.map((o) => (
          <p key={o.entityId} className="text-muted">
            Stays on: {o.name} (a button or remote)
          </p>
        ))}
        {row.others.length === 0 && <p className="text-muted">{row.warnings.length ? "Check the notes below." : "Nothing of yours needs switching off."}</p>}
      </Part>
      <Part title="What will be different">
        {unused.length > 0 && <p>Yours also looks at: {nameList(unused)}. Taxis doesn't.</p>}
        {row.warnings.map((warning) => (
          <p key={warning} className="text-warn">
            {warning}
          </p>
        ))}
        {double.length > 0 && <p className="text-warn">{nameList(double)} stays on too, so both will control the same things.</p>}
        {!unused.length && !row.warnings.length && !double.length && <p className="text-muted">Taxis found no differences to tell you about.</p>}
      </Part>
      <div className="flex flex-wrap items-center gap-2">
        <Button tone="primary" className="min-h-11" disabled={busy} aria-busy={busy} onClick={confirm}>
          {busy ? "Switching over…" : "Switch over"}
        </Button>
        <Button tone="ghost" className="min-h-11" disabled={busy} onClick={cancel}>
          Cancel
        </Button>
        <span className="text-xs text-muted">You can hand it back at any time.</span>
      </div>
    </>
  );
}

function Result({
  action,
  result,
  row,
  handBack,
  close,
}: {
  action: Action;
  result: HandoverActionResponse;
  row?: HandoverRow;
  handBack: () => void;
  close: () => void;
}) {
  return (
    <>
      {!result.ok && (
        <p role="alert" className="text-[13px] text-danger">
          {result.error}
        </p>
      )}
      <ul className="flex flex-col gap-1 text-[13px]">
        {(result.steps ?? []).map((step) => (
          <li key={`${step.id}:${step.to}`} className="flex items-start gap-2">
            {step.ok ? (
              <Check className="mt-0.5 size-4 shrink-0 text-on" aria-label="Done" />
            ) : (
              <X className="mt-0.5 size-4 shrink-0 text-danger" aria-label="Failed" />
            )}
            <span className="min-w-0">
              <strong className="font-medium">{step.name}</strong>: {step.message}
            </span>
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        {result.ok && action === "go-live" && row && (
          <Button className="min-h-11" onClick={handBack}>
            Hand back
          </Button>
        )}
        <Button tone="ghost" className="min-h-11" onClick={close}>
          Close
        </Button>
      </div>
    </>
  );
}

const SHOWN = 8;

// Recipes that fit a room and aren't installed, planned the way Recipes plans them.
function ReadyToInstall({ h, go, busy: switching, empty }: { h: Hierarchy; go: (r: Route) => void; busy: boolean; empty: boolean }) {
  const { cells } = useRecipeCells(h);
  const { propose, busy, reviewChanges, inventorySaving, parametersSaving } = useTaxis();
  const fit = installable(cells);
  if (!fit.length)
    return empty ? (
      <EmptyState
        title="Taxis has made no automations yet"
        action={
          <Button className="min-h-11" onClick={() => go(RECIPES)}>
            Open Ready-made
          </Button>
        }
      />
    ) : null;
  return (
    <Section id="go-live-install" title="Ready to install" description="These fit a room and are not installed yet.">
      <ul className="divide-y divide-line rounded-lg border border-line bg-surface">
        {fit.slice(0, SHOWN).map((cell) => (
          <li key={`${cell.areaId}:${cell.recipe}`} className="flex flex-wrap items-center gap-3 p-3.5">
            <div className="min-w-[12rem] flex-1 wrap-anywhere">
              <h3 className="text-sm font-semibold">{cell.areaName}</h3>
              <p className="text-[13px]">{RECIPE_LABEL[cell.recipe]}</p>
              <p className={`text-xs ${cell.controlledBy.length ? "text-warn" : "text-muted"}`}>{installFact(cell)}</p>
            </div>
            <Button
              className="min-h-11"
              disabled={switching || busy || inventorySaving || parametersSaving}
              aria-label={`${reviewChanges ? "Add to Changes" : "Apply"}: ${cell.areaName}, ${RECIPE_LABEL[cell.recipe]}`}
              onClick={() => void propose(recipeChangeInputs([cell]))}
            >
              {reviewChanges ? "Add to Changes" : "Apply"}
            </Button>
          </li>
        ))}
      </ul>
      {fit.length > SHOWN && (
        <Button className="min-h-11 self-start" disabled={switching} onClick={() => go(RECIPES)}>
          {fit.length - SHOWN} more under Ready-made
        </Button>
      )}
    </Section>
  );
}
