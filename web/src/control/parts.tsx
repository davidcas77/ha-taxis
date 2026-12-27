import { useEffect, useRef, useState, type ButtonHTMLAttributes, type ReactNode } from "react";

import { latestOnly, sendLater } from "./store.ts";

// The panel's controls: a switch, a slider, a stepper and a button, each at
// least 44 px to the touch.

export function Press({ quiet, pressed, className = "", ...props }: ButtonHTMLAttributes<HTMLButtonElement> & { quiet?: boolean; pressed?: boolean }) {
  const tone = pressed
    ? "border-accent bg-accent-soft font-medium text-accent"
    : quiet
      ? "border-transparent text-muted hover:text-fg"
      : "border-line bg-surface hover:bg-sunken";
  return (
    <button
      type="button"
      {...props}
      className={`inline-flex min-h-11 min-w-11 items-center justify-center gap-1.5 rounded-lg border px-3 text-sm disabled:cursor-not-allowed disabled:opacity-50 ${tone} ${className}`}
    />
  );
}

// A small round button: 36 px to the eye, 44 to the finger.
export const chip =
  "relative inline-flex h-9 items-center gap-1.5 rounded-full border px-3 text-[13px] tabular-nums after:absolute after:inset-x-0 after:-inset-y-1 disabled:cursor-not-allowed disabled:opacity-50";

/** Titled blocks that share rows: each as wide as its cards, one column on a phone. */
export function Blocks({ blocks }: { blocks: { key: string; count: number; node: ReactNode }[] }) {
  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-4">
      {blocks.map(({ key, count, node }) => (
        <div
          key={key}
          className="min-w-0"
          style={{ flex: `${count} 1 min(100%, ${count * 300 + (count - 1) * 12}px)`, maxWidth: count * 360 + (count - 1) * 12 }}
        >
          {node}
        </div>
      ))}
    </div>
  );
}

export function Switch({ label, checked, disabled, onToggle }: { label: string; checked: boolean; disabled?: boolean; onToggle: () => void }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      onClick={onToggle}
      className="flex h-11 w-12 shrink-0 items-center justify-center rounded-lg disabled:cursor-not-allowed disabled:opacity-50"
    >
      <span aria-hidden className={`panel-track relative h-6 w-11 rounded-full ${checked ? "bg-accent" : "bg-off"}`}>
        <span className={`panel-knob absolute top-0.5 left-0.5 size-5 rounded-full bg-[var(--on-accent)] ${checked ? "translate-x-5" : ""}`} />
      </span>
    </button>
  );
}

export function Slider({
  label,
  value,
  min = 0,
  max = 100,
  step = 1,
  valueText,
  disabled,
  onRelease,
  onSet,
  empty,
}: {
  label: string;
  value: number;
  // Nothing is on: an empty track, no knob that would read as a level.
  empty?: boolean;
  min?: number;
  max?: number;
  step?: number;
  valueText: (v: number) => string;
  disabled?: boolean;
  // Send only when let go (covers), not while dragging.
  onRelease?: boolean;
  onSet: (v: number) => Promise<unknown>;
}) {
  const [drag, setDrag] = useState<number | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const set = useRef(onSet);
  set.current = onSet;
  const [push] = useState(() => latestOnly<number>((v) => set.current(v)));
  const sending = useRef(Promise.resolve());
  useEffect(() => {
    // The native change event: the slider was let go, or moved by a key.
    const element = input.current!;
    const done = (send: boolean) => {
      const v = Number(element.value);
      if (send && onRelease) sending.current = push(v);
      void sending.current.then(() => setDrag((now) => (now === v ? null : now)));
    };
    // Let go where it began, there is no change event: clear it here too. A
    // while later: a touch browser may send the change after a redraw.
    let waiting: ReturnType<typeof setTimeout> | undefined;
    const let_go = () => {
      clearTimeout(waiting);
      waiting = setTimeout(() => done(false), 150);
    };
    const changed = () => {
      clearTimeout(waiting);
      done(true);
    };
    element.addEventListener("change", changed);
    for (const type of ["pointerup", "pointercancel", "blur"]) element.addEventListener(type, let_go);
    return () => {
      clearTimeout(waiting);
      element.removeEventListener("change", changed);
      for (const type of ["pointerup", "pointercancel", "blur"]) element.removeEventListener(type, let_go);
    };
  }, [onRelease, push]);
  const shown = drag ?? value;
  return (
    <input
      ref={input}
      type="range"
      aria-label={label}
      aria-valuetext={empty && drag === null ? "Off" : valueText(shown)}
      min={min}
      max={max}
      step={step}
      value={shown}
      disabled={disabled}
      onChange={(e) => {
        const v = Number(e.target.value);
        setDrag(v);
        if (!onRelease) sending.current = push(v);
      }}
      className={`h-11 w-full min-w-0 touch-pan-y accent-accent disabled:cursor-not-allowed disabled:opacity-50 ${empty && drag === null ? "panel-empty" : ""}`}
    />
  );
}

/** Minus and plus around a value: fast presses add up and are sent once. */
export function Stepper({
  label,
  value,
  step,
  min,
  max,
  disabled,
  format,
  onSet,
}: {
  label: string;
  value: number;
  step: number;
  min: number;
  max: number;
  disabled?: boolean;
  format: (v: number) => string;
  onSet: (v: number) => void;
}) {
  const [pending, setPending] = useState<number | null>(null);
  const set = useRef(onSet);
  set.current = onSet;
  const [later] = useState(() =>
    sendLater<number>((v) => {
      set.current(v);
      setPending(null);
    }, 600),
  );
  useEffect(() => later.flush, [later]);
  const shown = pending ?? value;
  const move = (by: number) => {
    const next = Math.min(max, Math.max(min, Math.round((shown + by) * 10) / 10));
    setPending(next);
    later.push(next);
  };
  return (
    <div className="flex items-center gap-2">
      <Press aria-label={`Lower ${label}`} disabled={disabled || shown <= min} onClick={() => move(-step)} className="text-lg">
        −
      </Press>
      <output aria-label={label} aria-live="polite" className="min-w-14 text-center text-lg font-medium tabular-nums">
        {format(shown)}
      </output>
      <Press aria-label={`Raise ${label}`} disabled={disabled || shown >= max} onClick={() => move(step)} className="text-lg">
        +
      </Press>
    </div>
  );
}

export function PanelSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-2">
      <h2 className="text-sm font-semibold text-muted">{title}</h2>
      {children}
    </section>
  );
}

export const tileGrid = "grid grid-cols-[repeat(auto-fill,minmax(min(280px,100%),1fr))] gap-3";
