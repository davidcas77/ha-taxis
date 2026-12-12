import type { RoomLightControllersResponse } from "../../shared/health/lights.ts";
import type { LightRuleEffect, LightRuleState, LightRuleTrigger, RoomLightController } from "../../shared/health/room-light-behavior.ts";
import type { Hierarchy } from "../../shared/types.ts";
import type { Route } from "./route.ts";

const stateLabels: Record<LightRuleState, string> = { enabled: "Enabled", disabled: "Disabled", unverified: "State unverified" };
const triggerLabels: Record<LightRuleTrigger, string> = {
  motion: "Motion/occupancy",
  button: "Button",
  timer: "Timer event",
  other: "Other trigger",
  unclear: "Trigger unclear",
};
const effectLabels: Record<LightRuleEffect, string> = {
  turn_on: "Turn on",
  turn_off: "Turn off",
  toggle: "Toggle",
  scene: "Apply scene",
  possible: "Possible link",
};

const hasAction = (rule: RoomLightController) => rule.targets.some(({ effects }) => effects.some((effect) => effect !== "possible"));
const only = ({ triggers }: RoomLightController, kind: LightRuleTrigger) => triggers.length === 1 && triggers[0] === kind;
function roomLightingReadIsOlder(result: RoomLightControllersResponse | null, h: Hierarchy) {
  if (!result?.ok) return false;
  const current = Date.parse(h.fetchedAt);
  const observed = Date.parse(result.readAt);
  return Number.isFinite(current) && (!Number.isFinite(observed) || observed < current);
}
export const hasEnabledMotionLighting = (result: RoomLightControllersResponse | null, h: Hierarchy) =>
  Boolean(
    result?.ok && !roomLightingReadIsOlder(result, h) && result.controllers.some((rule) => rule.state === "enabled" && only(rule, "motion") && hasAction(rule)),
  );

const states = ["enabled", "disabled", "unverified"] as const;
const counts = (rules: RoomLightController[]) =>
  states
    .flatMap((state) => {
      const total = rules.filter((rule) => rule.state === state).length;
      return total ? [`${total} ${state}`] : [];
    })
    .join(", ");

export function RoomLightBehavior({
  h,
  result,
  go,
  mappedLights,
}: {
  h: Hierarchy;
  result: RoomLightControllersResponse | null;
  go: (route: Route) => void;
  mappedLights?: ReadonlySet<string>;
}) {
  if (!result?.ok || roomLightingReadIsOlder(result, h)) {
    return (
      <p className="text-muted" role={result?.ok === false ? "alert" : "status"}>
        {result?.ok
          ? "Refresh the room to check current rule states."
          : result
            ? "Home Assistant could not verify the lighting rules."
            : "Reading lighting rules…"}
      </p>
    );
  }
  const scope = mappedLights ? "mapped lights" : "room lights";
  const rules = result.controllers.flatMap((rule) => {
    const targets = mappedLights ? rule.targets.filter(({ id }) => mappedLights.has(id)) : rule.targets;
    return targets.length ? [{ ...rule, targets }] : [];
  });
  const exact = rules.filter(hasAction);
  const motion = exact.filter((rule) => only(rule, "motion"));
  const buttons = exact.filter((rule) => only(rule, "button"));
  const other = exact.filter((rule) => !only(rule, "motion") && !only(rule, "button"));
  const possible = rules.length - exact.length;
  const groups = [
    motion.length ? `Motion lighting (${counts(motion)})` : "",
    buttons.length ? `Button shortcuts (${counts(buttons)})` : "",
    other.length ? `Other or unclear triggers (${counts(other)})` : "",
    possible ? `${possible} possible ${possible === 1 ? "link" : "links"}` : "",
  ].filter(Boolean);
  const next =
    motion.length > 0 && motion.every((rule) => rule.state === "disabled")
      ? "Check the disabled motion rules’ triggers, conditions and targets before enabling one."
      : rules.some((rule) => rule.state === "unverified")
        ? "Check the unverified rules in Home Assistant before changing the setup."
        : rules.length > 0
          ? "Compare these rules before enabling or adding another."
          : "Check scenes, templates and other controls before adding a rule.";
  return (
    <div className="grid gap-1">
      <p className="font-medium">{groups.length ? groups.join(" · ") : `No saved action for the ${scope} was found.`}</p>
      <p className="text-muted">{next}</p>
      {rules.length > 0 && (
        <details>
          <summary className="cursor-pointer rounded text-accent">Review lighting rules ({rules.length})</summary>
          <ul className="mt-2 grid gap-2">
            {rules.map(({ id, entityId, name, state, triggers, targets }) => (
              <li key={id} className="grid gap-0.5 border-l border-line pl-2 wrap-anywhere">
                {entityId && Object.hasOwn(h.entities, entityId) ? (
                  <button
                    type="button"
                    className="w-fit text-left font-medium text-accent hover:underline"
                    onClick={() => go({ page: "organize", type: "automations", id: entityId })}
                  >
                    {name}
                  </button>
                ) : (
                  <span className="font-medium">{name}</span>
                )}
                <p className="text-muted">
                  {stateLabels[state]} · {triggers.length ? triggers.map((trigger) => triggerLabels[trigger]).join(" + ") : "No enabled saved trigger"}
                </p>
                {targets.map(({ id, effects }) => (
                  <p key={id} className="text-muted">
                    {effects.map((effect) => effectLabels[effect]).join(" / ")} · {h.entities[id]?.name ?? id}
                  </p>
                ))}
              </li>
            ))}
          </ul>
          <p className="mt-2 text-muted">These triggers and actions come from saved rules. Open a rule to inspect its retained traces.</p>
        </details>
      )}
      {result.unreadable > 0 && <p className="text-muted">Configurations unavailable: {result.unreadable}. Other rules may also control these lights.</p>}
    </div>
  );
}
