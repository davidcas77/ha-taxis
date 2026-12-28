import { describe, expect, it } from "vitest";
import type { HomeObserverResponse } from "../../shared/home-observer.ts";
import type { Hierarchy } from "../../shared/types.ts";
import type { HomeMotionLightResponse } from "../../shared/room-motion-light.ts";
import { MOTION_LIGHT_UNREAD, motionLightNews } from "./home-motion-light.tsx";
import { observerNews } from "./home-observer.tsx";

const observer = (change: object = {}) =>
  ({
    ok: true,
    available: true,
    enabled: true,
    running: false,
    failed: false,
    stale: false,
    snapshot: null,
    lastAttemptAt: null,
    ...change,
  }) as HomeObserverResponse;
const snapshot = (detected: number) => ({ changes: [{ check: "unavailable", detected, cleared: 0, escalated: 0, inputsChanged: 0 }] });

describe("observerNews", () => {
  it("says nothing while off, unread, unavailable or unchanged", () => {
    for (const result of [
      null,
      { ok: false, error: "no" } as HomeObserverResponse,
      observer({ available: false }),
      observer({ enabled: false, failed: true }),
      observer(),
      observer({ snapshot: snapshot(0) }),
    ])
      expect(observerNews(result)).toBeNull();
  });

  it("names a failure, an old observation and a change", () => {
    expect(observerNews(observer({ failed: true }))).toBe("The latest check did not complete.");
    expect(observerNews(observer({ stale: true }))).toBe("The last observation is out of date.");
    expect(observerNews(observer({ snapshot: snapshot(1) }))).toBe("Reporting or helper membership issues changed since the previous check.");
  });
});

describe("motionLightNews", () => {
  const h = { areas: { kitchen: { name: "Kitchen" } } } as unknown as Hierarchy;
  const finding = {
    areaId: "kitchen",
    observation: { kind: "observed", cadence: {}, duration: {} },
  };
  const monitor = (change: object = {}) =>
    ({ ok: true, available: true, monitorEnabled: true, enabled: true, finding, ...change }) as unknown as HomeMotionLightResponse;

  it("says nothing while off, paused, unavailable or without a pattern", () => {
    for (const result of [null, monitor({ enabled: false }), monitor({ monitorEnabled: false }), monitor({ available: false }), monitor({ finding: null })])
      expect(motionLightNews(result, h)).toBeNull();
  });

  it("names the room of a found pattern, and a read that failed", () => {
    expect(motionLightNews(monitor(), h)).toMatch(/^Kitchen · ./);
    expect(motionLightNews({ ok: false, error: "no" } as HomeMotionLightResponse, h)).toBe(MOTION_LIGHT_UNREAD);
  });
});
