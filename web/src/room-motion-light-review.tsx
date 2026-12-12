import { useEffect, useId, useMemo, useRef, useState } from "react";
import { ROOM_MOTION_LIGHT_HOURS, roomMotionLightSignal, type RoomMotionLightHours, type RoomMotionLightResponse } from "../../shared/room-motion-light.ts";
import type { EntityItem, Hierarchy } from "../../shared/types.ts";
import { api } from "./api.ts";
import { MotionLightEvidence } from "./motion-light-evidence.tsx";
import { Button, Field, inputClass } from "./ui.tsx";

const candidateState = (entity: EntityItem) => entity.state === "on" || entity.state === "off";

function DetectorOptions({ entities, placeholder }: { entities: readonly EntityItem[]; placeholder: string }) {
  return (
    <>
      <option value="">{placeholder}</option>
      {entities.map((entity) => (
        <option key={entity.entityId} value={entity.entityId}>
          {entity.name}
          {entities.some((other) => entity !== other && entity.name === other.name) && ` · ${entity.entityId}`}
          {!candidateState(entity) && " · current state unavailable"}
        </option>
      ))}
    </>
  );
}

function selectedEntity(entities: readonly EntityItem[], choice: string | null) {
  return choice === null && entities.length === 1 ? entities[0] : entities.find(({ entityId }) => entityId === choice);
}

export function RoomMotionLightReview({ h, areaId }: { h: Hierarchy; areaId: string }) {
  const control = useId();
  const [motionChoice, setMotion] = useState<string | null>(null);
  const [lightChoice, setLight] = useState<string | null>(null);
  const [hours, setHours] = useState<RoomMotionLightHours>(ROOM_MOTION_LIGHT_HOURS[0]);
  const [reading, setReading] = useState(false);
  const [result, setResult] = useState<{ key: string; response: RoomMotionLightResponse } | null>(null);
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);

  const { motionOptions, lightOptions } = useMemo(() => {
    const entities = Object.values(h.entities);
    const ordered = (a: EntityItem, b: EntityItem) => a.name.localeCompare(b.name) || a.entityId.localeCompare(b.entityId);
    return {
      motionOptions: entities.filter((entity) => roomMotionLightSignal(h, areaId, entity, "motion")).sort(ordered),
      lightOptions: entities.filter((entity) => roomMotionLightSignal(h, areaId, entity, "light")).sort(ordered),
    };
  }, [h, areaId]);
  const motion = selectedEntity(motionOptions, motionChoice)?.entityId ?? "";
  const light = selectedEntity(lightOptions, lightChoice)?.entityId ?? "";
  const key = JSON.stringify([h.fetchedAt, motion, light, hours]);
  const response = result?.key === key ? result.response : null;

  const read = async () => {
    if (!motion || !light || active.current) return;
    const request = new AbortController();
    active.current = request;
    setResult(null);
    setReading(true);
    const response = await api.roomMotionLightHistory(areaId, hours, motion, light, request.signal);
    if (request.signal.aborted) return;
    active.current = null;
    setResult({ key, response });
    setReading(false);
  };

  return (
    <details className="min-w-0 rounded-lg border border-line bg-surface p-3">
      <summary className="cursor-pointer rounded text-sm font-semibold">Check motion and light patterns</summary>
      <div className="mt-2 grid gap-2">
        {motionOptions.length === 0 || lightOptions.length === 0 ? (
          <p className="text-xs text-muted">
            This check needs an eligible motion detector and light assigned to this room. Check the room’s equipment in Home Assistant.
          </p>
        ) : (
          <>
            <p className="text-xs text-muted">
              Look for regularly spaced starts or repeated light on-times in Home Assistant Recorder. The check is read-only and stays in Taxis.
            </p>
            <form
              className="grid min-w-0 gap-2 sm:grid-cols-2"
              onSubmit={(event) => {
                event.preventDefault();
                void read();
              }}
            >
              <Field htmlFor={`${control}-motion`} label="Motion detector">
                <select
                  id={`${control}-motion`}
                  className={`${inputClass} min-w-0`}
                  value={motion}
                  disabled={reading}
                  onChange={(event) => {
                    setMotion(event.target.value);
                    setResult(null);
                  }}
                >
                  <DetectorOptions entities={motionOptions} placeholder="Choose a motion detector" />
                </select>
              </Field>
              <Field htmlFor={`${control}-light`} label="Light">
                <select
                  id={`${control}-light`}
                  className={`${inputClass} min-w-0`}
                  value={light}
                  disabled={reading}
                  onChange={(event) => {
                    setLight(event.target.value);
                    setResult(null);
                  }}
                >
                  <DetectorOptions entities={lightOptions} placeholder="Choose a light" />
                </select>
              </Field>
              <div className="flex min-w-0 flex-wrap items-end gap-2 sm:col-span-2">
                <Field htmlFor={`${control}-hours`} label="History window">
                  <select
                    id={`${control}-hours`}
                    className={inputClass}
                    value={hours}
                    disabled={reading}
                    onChange={(event) => {
                      setHours(ROOM_MOTION_LIGHT_HOURS.find((value) => String(value) === event.target.value) ?? ROOM_MOTION_LIGHT_HOURS[0]);
                      setResult(null);
                    }}
                  >
                    <option value="24">Last 24 hours</option>
                    <option value="168">Last 7 days</option>
                  </select>
                </Field>
                <Button type="submit" disabled={!motion || !light || reading}>
                  Check history
                </Button>
              </div>
            </form>
            {reading && (
              <p role="status" className="text-xs text-muted">
                Reading Recorder history…
              </p>
            )}
            {response?.ok === false && (
              <p role="alert" className="text-xs text-danger">
                {response.error}
              </p>
            )}
            <div aria-live="polite" className="min-w-0">
              {response?.ok && (
                <div className="rounded-md border border-line px-3 py-2">
                  <MotionLightEvidence result={response} motion={motion} light={light} />
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </details>
  );
}
