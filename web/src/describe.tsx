import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";

import { strongReady } from "../../shared/ai.ts";
import { DRAFT_DESCRIPTION_MAX, DRAFT_ROOMS_MAX, type InstalledDraftItem } from "../../shared/automation-draft-api.ts";
import type { Change, Hierarchy } from "../../shared/types.ts";
import { api, control } from "./api.ts";
import { DraftSections } from "./change-description.tsx";
import { useLiveStream, useStates, useStatus } from "./control/hooks.ts";
import {
  answerText,
  askable,
  canMake,
  createComposer,
  draftsApplied,
  gotFresh,
  needsFresh,
  offersOff,
  offersOn,
  offLine,
  startsLine,
  STARTS_UNKNOWN,
  switchInput,
  turnOff,
  warningLines,
  type Answer,
  type Composer,
} from "./describe-data.ts";
import { AI_SETTINGS, type Route } from "./route.ts";
import { useTaxis } from "./state.tsx";
import { Badge, Button, Card, Field, inputClass, PageHeader, Section } from "./ui.tsx";

// "Describe" (docs/design/automation-drafts.md): an automation from the user's
// own words, and the switching of those already installed.

const CHANGES: Route = { page: "changes" };

export function DescribePanel({ h, go }: { h: Hierarchy; go: (r: Route) => void }) {
  const { changes, version, propose, removeChange, busy, reviewChanges } = useTaxis();
  useLiveStream();

  const [composer] = useState(() => createComposer({ context: api.draftContext, make: api.makeDraft }));
  const s = useSyncExternalStore(composer.subscribe, composer.get);
  // Reading what would be sent is free; only the button makes a paid call.
  useEffect(() => {
    const timer = setTimeout(() => void composer.load(), 500);
    return () => clearTimeout(timer);
  }, [composer, s.description, s.areaIds]);

  // Said before anything is typed; the preview's own answer wins once it is there.
  const [configured, setConfigured] = useState(true);
  useEffect(() => {
    void api.ai().then((r) => r.ok && setConfigured(strongReady(r.ai, r.ai.keySet)));
  }, []);
  const needsSetup = s.preview ? !s.preview.aiReady : !configured;

  const [drafts, setDrafts] = useState<InstalledDraftItem[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const turn = useRef(0);
  const load = useCallback(async (refresh: boolean) => {
    const mine = ++turn.current;
    const response = await api.automationDrafts(refresh);
    const read = response.ok ? response.drafts : null;
    if (mine !== turn.current) return read;
    if (response.ok) {
      if (refresh) gotFresh();
      setDrafts(response.drafts);
    }
    setListError(response.ok ? null : response.error);
    return read;
  }, []);
  useEffect(() => {
    void load(needsFresh());
  }, [load, h.fetchedAt, version]);

  // With review off, adding a change applies it: the list is then out of date.
  const send = async (input: Parameters<typeof propose>[0]) => {
    const ok = await propose(input);
    if (ok && !reviewChanges) {
      draftsApplied();
      await load(true);
    }
    return ok;
  };

  const [added, setAdded] = useState<string | null>(null);
  const add = async (answer: Extract<Answer, { status: "drafted" }>) => {
    if (await send(answer.change)) setAdded(answer.automationId);
  };

  return (
    <>
      <div className="flex flex-col gap-1">
        <PageHeader title="Describe" />
        <p className="text-[13px] text-muted">Say what should happen. An AI drafts an automation, Taxis checks it, and you decide.</p>
      </div>

      {needsSetup && (
        <Card tone="warn" className="flex flex-wrap items-center gap-3 text-[13px]">
          <p className="min-w-[12rem] flex-1">
            Making a draft needs your own AI service with a Strong model. Drafts you already have are listed below and can still be switched.
          </p>
          <Button className="min-h-11" onClick={() => go(AI_SETTINGS)}>
            Open AI settings
          </Button>
        </Card>
      )}

      <Compose h={h} s={s} edit={composer.edit} load={() => void composer.load()} make={() => void composer.make()} />

      {/* Always there, so that progress and results are read out. */}
      <p role="status" aria-live="polite" className="sr-only">
        {s.making ? "Making a draft…" : s.answer ? (s.answer.status === "drafted" ? "The draft is ready below." : answerText(s.answer)) : ""}
      </p>

      {s.answer && s.answer.status !== "drafted" && (
        <Card tone="warn" className="text-[13px] wrap-anywhere">
          {answerText(s.answer)}
        </Card>
      )}
      {s.answer?.status === "drafted" && (
        <Drafted
          answer={s.answer}
          added={added === s.answer.automationId}
          busy={busy}
          review={reviewChanges}
          add={add}
          discard={composer.discard}
          open={() => go(CHANGES)}
        />
      )}

      <Section id="describe-installed" title="Drafts in Home Assistant">
        <div className="flex flex-wrap items-center gap-2 text-[13px]">
          {listError && (
            <p role="alert" className="text-danger">
              {listError}
            </p>
          )}
          <Button className="min-h-11" onClick={() => void load(true)}>
            Refresh
          </Button>
        </div>
        {!drafts && !listError && (
          <p role="status" className="text-[13px] text-muted">
            Reading your automations…
          </p>
        )}
        {drafts && (
          <Installed
            drafts={drafts}
            changes={changes}
            busy={busy}
            turnOn={(item) => void send(switchInput(item, true))}
            turnOff={(item, answered) =>
              turnOff(item, changes, {
                control: async (request) => {
                  const answer = await control(request);
                  if (answer.ok) answered();
                  return answer;
                },
                read: () => load(true),
                propose: send,
                removeChange,
              })
            }
            open={() => go(CHANGES)}
          />
        )}
        <p className="text-xs text-muted">
          A switch made in Home Assistant itself lasts until the next restart or reload. Taxis never deletes these automations: delete one in Home Assistant
          under Settings, Automations &amp; scenes.
        </p>
      </Section>
    </>
  );
}

function Compose({
  h,
  s,
  edit,
  load,
  make,
}: {
  h: Hierarchy;
  s: Composer;
  edit: (patch: Partial<Pick<Composer, "description" | "areaIds">>) => void;
  load: () => void;
  make: () => void;
}) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (s.lookAgain) setOpen(true);
  }, [s.lookAgain]);
  const rooms = [...h.floors.flatMap((f) => f.areaIds), ...h.looseAreaIds];
  const full = s.areaIds.length >= DRAFT_ROOMS_MAX;
  const p = s.preview;
  return (
    <Card className="flex flex-col gap-3">
      <Field label="What should happen?" htmlFor="describe-text" hint={`${s.description.length} of ${DRAFT_DESCRIPTION_MAX} characters`}>
        <textarea
          id="describe-text"
          rows={3}
          className={inputClass}
          maxLength={DRAFT_DESCRIPTION_MAX}
          disabled={s.making}
          placeholder="When the study window stays open for ten minutes, turn the heating off"
          value={s.description}
          onChange={(e) => edit({ description: e.target.value })}
        />
      </Field>
      <fieldset className="min-w-0" disabled={s.making}>
        <legend className="text-xs font-medium text-muted">Rooms (1 to {DRAFT_ROOMS_MAX})</legend>
        <div className="grid grid-cols-2 gap-x-3 sm:grid-cols-3">
          {rooms.map((id) => {
            const checked = s.areaIds.includes(id);
            return (
              <label key={id} className="flex min-h-11 min-w-0 items-center gap-2 text-[13px]">
                <input
                  type="checkbox"
                  className="size-5 shrink-0"
                  checked={checked}
                  disabled={full && !checked}
                  onChange={() => edit({ areaIds: checked ? s.areaIds.filter((x) => x !== id) : [...s.areaIds, id] })}
                />
                <span className="min-w-0 wrap-anywhere">{h.areas[id].name}</span>
              </label>
            );
          })}
        </div>
      </fieldset>
      <details className="text-xs" open={open} onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary className="min-h-11 cursor-pointer content-center text-accent">What will be sent</summary>
        {p ? (
          <div className="flex min-w-0 flex-col gap-2">
            <p>
              {p.sent} {p.sent === 1 ? "entity is" : "entities are"} sent.
              {p.leftOut > 0 && ` ${p.leftOut} ${p.leftOut === 1 ? "was" : "were"} left out: choose fewer rooms.`}
            </p>
            {[p.system, p.content].map((text, i) => (
              <pre
                key={i}
                tabIndex={0}
                aria-label={i ? "Your description and entities" : "Instructions"}
                className="max-h-64 overflow-auto rounded border border-line bg-bg p-2 whitespace-pre-wrap wrap-anywhere"
              >
                {text}
              </pre>
            ))}
          </div>
        ) : (
          <p className="text-muted">{s.loading ? "Reading…" : "Write what should happen and choose a room first."}</p>
        )}
      </details>
      {s.error && (
        <div role="alert" className="flex flex-wrap items-center gap-2 text-[13px] text-danger">
          {s.error}
          {!p && !s.loading && askable(s) && (
            <Button className="min-h-11" onClick={load}>
              Try again
            </Button>
          )}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-2">
        <Button tone="primary" className="min-h-11" disabled={!canMake(s)} aria-busy={s.making} onClick={make}>
          {s.making ? "Making a draft…" : "Make a draft"}
        </Button>
        <span className="text-xs text-muted">A paid call to your own AI service, sent once each time you press.</span>
      </div>
    </Card>
  );
}

function Drafted({
  answer,
  added,
  busy,
  review,
  add,
  discard,
  open,
}: {
  answer: Extract<Answer, { status: "drafted" }>;
  added: boolean;
  busy: boolean;
  review: boolean;
  add: (answer: Extract<Answer, { status: "drafted" }>) => Promise<void>;
  discard: () => void;
  open: () => void;
}) {
  return (
    <Section id="describe-draft" title="The draft">
      <Card className="flex flex-col gap-2 text-[13px] wrap-anywhere">
        <p>
          <span className="text-muted">Name: </span>
          {answer.draft.alias}
        </p>
        <DraftSections words={answer.words} />
        <Warnings lines={warningLines(answer.warnings)} />
        <p className="text-xs text-muted">Taxis can't detect a loop through the physical world, such as a heater and a temperature sensor.</p>
        {added ? (
          <div className="flex flex-wrap items-center gap-2">
            <p>
              {review ? "Added to Changes. It arrives switched off: apply it, then turn it on here." : "Installed, switched off. Turn it on below when ready."}
            </p>
            {review && (
              <Button className="min-h-11" onClick={open}>
                Open Changes
              </Button>
            )}
            <Button tone="ghost" className="min-h-11" onClick={discard}>
              Close
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Button tone="primary" className="min-h-11" disabled={busy} onClick={() => void add(answer)}>
              {review ? "Add to changes" : "Apply"}
            </Button>
            <Button tone="ghost" className="min-h-11" onClick={discard}>
              Discard
            </Button>
            <span className="text-xs text-muted">It arrives switched off.</span>
          </div>
        )}
      </Card>
    </Section>
  );
}

export function Warnings({ lines }: { lines: string[] }) {
  return lines.map((line) => (
    <p key={line} className="text-warn">
      {line}
    </p>
  ));
}

function Installed({
  drafts,
  changes,
  busy,
  turnOn,
  turnOff: off,
  open,
}: {
  drafts: InstalledDraftItem[];
  changes: Change[];
  busy: boolean;
  turnOn: (item: Extract<InstalledDraftItem, { kind: "untouched" }>) => void;
  // `answered`: called as soon as Home Assistant took the press.
  turnOff: (item: InstalledDraftItem, answered: () => void) => Promise<string | null>;
  open: () => void;
}) {
  const states = useStates(drafts.map((d) => d.entityId));
  const live = useStatus().state === "live";
  const [pressed, setPressed] = useState<ReadonlySet<string>>(new Set());
  const [working, setWorking] = useState<ReadonlySet<string>>(new Set());
  const [notes, setNotes] = useState<Record<string, string | null>>({});
  // Presses taken but not yet seen in the live state.
  const [sent, setSent] = useState<ReadonlySet<string>>(new Set());
  const unsend = (id: string) => setSent((x) => new Set([...x].filter((y) => y !== id)));
  useEffect(() => {
    for (const d of drafts) if (live && sent.has(d.id) && states(d.entityId)?.s === "off") unsend(d.id);
  });

  const press = async (item: InstalledDraftItem) => {
    setPressed((x) => new Set(x).add(item.id));
    setWorking((x) => new Set(x).add(item.id));
    setNotes((x) => ({ ...x, [item.id]: null }));
    unsend(item.id);
    const note = await off(item, () => setSent((x) => new Set(x).add(item.id)));
    setNotes((x) => ({ ...x, [item.id]: note }));
    setWorking((x) => new Set([...x].filter((id) => id !== item.id)));
  };

  if (!drafts.length) return <p className="text-[13px] text-muted">None yet.</p>;
  return (
    <ul className="flex flex-col gap-2">
      {drafts.map((item) => (
        <li key={item.id}>
          <DraftItem
            item={item}
            live={live ? states(item.entityId)?.s : undefined}
            pressed={pressed.has(item.id)}
            sent={sent.has(item.id)}
            note={notes[item.id] ?? null}
            waiting={changes.some((c) => c.targetId === item.id)}
            open={open}
          >
            {offersOn(item, (live && states(item.entityId)?.s) || item.state) && (
              <Button
                className="min-h-11 min-w-24"
                disabled={busy}
                aria-label={`Turn on ${item.name}`}
                onClick={() => {
                  setPressed((x) => new Set([...x].filter((id) => id !== item.id)));
                  unsend(item.id);
                  turnOn(item);
                }}
              >
                Turn on
              </Button>
            )}
            {/* Never held back by anything else going on. */}
            {offersOff(item, (live && states(item.entityId)?.s) || item.state, changes) && (
              <Button className="min-h-11 min-w-24" disabled={working.has(item.id)} aria-label={`Turn off ${item.name}`} onClick={() => void press(item)}>
                Turn off
              </Button>
            )}
          </DraftItem>
        </li>
      ))}
    </ul>
  );
}

export function DraftItem({
  item,
  live,
  pressed,
  sent,
  note,
  waiting,
  open,
  children,
}: {
  item: InstalledDraftItem;
  // The live state, when the stream is up to date.
  live: string | undefined;
  pressed: boolean;
  sent?: boolean;
  // What the Turn off press answered, if not a plain yes.
  note: string | null;
  waiting: boolean;
  open: () => void;
  children?: ReactNode;
}) {
  const state = live ?? item.state;
  const off = offLine(item, live, pressed, sent);
  return (
    <Card className="flex flex-col gap-2 text-[13px] wrap-anywhere">
      <div className="flex flex-wrap items-center gap-2">
        <div className="min-w-[12rem] flex-1">
          <h3 className="text-sm font-semibold">{item.name}</h3>
          <p className="text-xs text-muted">{item.entityId}</p>
        </div>
        <Badge tone={state === "on" ? "ok" : state === "off" ? "muted" : "warn"}>{state === "on" ? "On" : state === "off" ? "Off" : "Unavailable"}</Badge>
        {children}
      </div>
      {item.kind === "untouched" && (
        <>
          <DraftSections words={item.words} />
          {item.starts === null ? (
            <p className="text-warn">{STARTS_UNKNOWN}</p>
          ) : (
            item.starts.length > 0 && <p className="text-warn">{startsLine(item.starts)}</p>
          )}
        </>
      )}
      {item.kind === "edited" && <p className="text-warn">Edited in Home Assistant. Taxis doesn't change it, so it can only be switched off here.</p>}
      {item.kind === "unreadable" && <p className="text-warn">Taxis couldn't read its settings, so it can only be switched off here.</p>}
      {note && (
        <p role="alert" className="text-danger">
          {note}
        </p>
      )}
      <p role="status" className={off ? "font-medium" : "sr-only"}>
        {off}
      </p>
      {waiting && (
        <p className="text-muted">
          A switch is waiting in{" "}
          <button type="button" className="min-h-11 font-medium text-accent underline" onClick={open}>
            Changes
          </button>
          .
        </p>
      )}
    </Card>
  );
}
