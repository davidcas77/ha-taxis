import type { OccupancyPattern, OccupancyPatterns, OccupancyTransitionCount } from "../../shared/room-occupancy.ts";

const FIVE_MINUTES_MICROS = 5 * 60 * 1_000_000;
const TWO_SECONDS_MICROS = 2 * 1_000_000;
type Binary = "on" | "off";
type Readings = { occupancy?: string; motion?: string; binary?: string; timer?: string };
const knownBinary = (state: string | undefined): state is Binary => state === "on" || state === "off";

export function recorderTimestamp(micros: number): string {
  const ms = Math.floor(micros / 1000);
  const formatted = new Date(ms).toISOString();
  const extra = micros - ms * 1000;
  return extra ? formatted.slice(0, -1) + String(extra).padStart(3, "0") + "Z" : formatted;
}

function intervals() {
  let started: number | null = null;
  let total = 0;
  let sustainedCount = 0;
  let sustained = 0;
  let longest: { from: number; until: number; duration: number } | null = null;
  const close = (until: number) => {
    if (started === null) return;
    const duration = until - started;
    if (duration > FIVE_MINUTES_MICROS) {
      sustainedCount++;
      sustained += duration;
    }
    if (duration > (longest?.duration ?? 0)) longest = { from: started, until, duration };
    started = null;
  };
  return {
    close,
    add(from: number, until: number, matches: boolean) {
      if (matches) {
        started ??= from;
        total += until - from;
      } else {
        close(from);
      }
    },
    finish(until: number): OccupancyPattern {
      close(until);
      return {
        totalMs: total / 1000,
        longest: longest && { from: recorderTimestamp(longest.from), until: recorderTimestamp(longest.until), durationMs: longest.duration / 1000 },
        sustainedCount,
        sustainedMs: sustained / 1000,
      };
    },
  };
}

const transitionCount = (): OccupancyTransitionCount => ({ binary: 0, occupancy: 0, matched: 0, tied: 0 });

export function occupancyPatterns(hasBinary: boolean, hasTimer: boolean) {
  const idle = hasTimer ? intervals() : null;
  const idleBinary = hasTimer && hasBinary ? { on: intervals(), off: intervals(), unknown: intervals() } : null;
  const occupancyOffBinaryOn = hasBinary ? intervals() : null;
  const occupiedClearBinaryOn = hasBinary ? intervals() : null;
  const counts = { on: transitionCount(), off: transitionCount() };
  let timerKnown = 0;
  let allKnown = 0;
  let binaryKnown = 0;
  let pending: { at: number; to: Binary } | null = null;

  return {
    gap(at: number) {
      for (const overlap of [idle, idleBinary?.on, idleBinary?.off, idleBinary?.unknown, occupancyOffBinaryOn, occupiedClearBinaryOn]) overlap?.close(at);
      pending = null;
    },
    interval(from: number, until: number, { occupancy, motion, binary, timer }: Readings) {
      const duration = until - from;
      const occupancyClear = occupancy === "on" && motion === "off";
      const clearIdle = occupancyClear && timer === "idle";
      const pairKnown = knownBinary(occupancy) && knownBinary(motion);
      const jointTimerKnown = pairKnown && (timer === "idle" || timer === "active" || timer === "paused");
      if (jointTimerKnown) timerKnown += duration;
      if (knownBinary(binary)) {
        if (knownBinary(occupancy)) binaryKnown += duration;
        if (jointTimerKnown) allKnown += duration;
      }
      idle?.add(from, until, clearIdle);
      idleBinary?.on.add(from, until, clearIdle && binary === "on");
      idleBinary?.off.add(from, until, clearIdle && binary === "off");
      idleBinary?.unknown.add(from, until, clearIdle && !knownBinary(binary));
      occupancyOffBinaryOn?.add(from, until, occupancy === "off" && binary === "on");
      occupiedClearBinaryOn?.add(from, until, occupancyClear && binary === "on");
    },
    transition(at: number, beforeFlag: string | undefined, beforeBinary: string | undefined, flag: string | undefined, binary: string | undefined) {
      if (!hasBinary || !knownBinary(beforeFlag) || !knownBinary(beforeBinary) || !knownBinary(flag) || !knownBinary(binary)) {
        pending = null;
        return;
      }
      if (binary !== beforeBinary) {
        counts[binary].binary++;
        // A new edge supersedes the earlier candidate. Only a flag still in
        // the source's previous direction can follow this edge.
        pending = beforeFlag === beforeBinary ? { at, to: binary } : null;
      }
      if (flag !== beforeFlag) {
        counts[flag].occupancy++;
        if (pending?.to === flag && at - pending.at <= TWO_SECONDS_MICROS) {
          counts[flag].matched++;
          if (at === pending.at) counts[flag].tied++;
        }
        pending = null;
      }
    },
    finish(until: number): OccupancyPatterns {
      return {
        occupiedClearIdle: idle?.finish(until) ?? null,
        occupiedClearIdleBinary: idleBinary
          ? { off: idleBinary.off.finish(until), on: idleBinary.on.finish(until), unknown: idleBinary.unknown.finish(until) }
          : null,
        occupancyOffBinaryOn: occupancyOffBinaryOn?.finish(until) ?? null,
        occupiedClearBinaryOn: occupiedClearBinaryOn?.finish(until) ?? null,
        binaryToOccupancy: hasBinary ? { jointKnownMs: binaryKnown / 1000, ...counts } : null,
        timerKnownMs: hasTimer ? timerKnown / 1000 : null,
        allKnownMs: hasTimer && hasBinary ? allKnown / 1000 : null,
      };
    },
  };
}
