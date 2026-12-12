import { describe, expect, it } from "vitest";
import { buttonAnalysisPreview } from "./analysis.ts";
import { buttonFixture } from "./fixture.ts";

const source = "event.remote_button";
const secondSource = "event.second_button";
const action = { action: "light.toggle", target: { entity_id: "light.bedroom_main" } };
const press = (state: unknown, entity_id: unknown = source) => ({ condition: "state", entity_id, attribute: "event_type", state });
const trigger = { trigger: "state", entity_id: source, not_from: ["unknown", "unavailable"] };
const offered = ["single_press", "multi_press", "long_press_start"];

function fixture(eventTypes: unknown = offered) {
  const f = buttonFixture();
  const event = f.raw.states.find(({ entity_id }) => entity_id === source)!;
  event.attributes!.event_types = eventTypes;
  const localControl = async () => {
    const read = await f.read();
    return { read, control: read.inventory.controls.find(({ id }) => id === "device:remote4")! };
  };
  return { ...f, localControl };
}

describe("local Buttons event-type diagnostics", () => {
  it("finds literal conditions in the enabled choose paths and leaves actual gesture matches intact", async () => {
    const f = fixture();
    f.addAutomation("fixture_choices", {
      triggers: [trigger],
      actions: [{ choose: ["Single press", "Double press", "Long press"].map((state) => ({ conditions: [press(state)], sequence: [action] })) }],
    });
    const { control, read } = await f.localControl();
    expect(control.eventTypeIssues).toEqual([
      {
        sourceEntityId: source,
        automationEntityId: "automation.fixture_choices",
        automationId: "fixture_choices",
        advertised: offered,
        triggerValues: [],
        conditionValues: ["Single press", "Double press", "Long press"],
      },
    ]);
    expect(control.gestures.filter((gesture) => gesture.eventEntity === source).every((gesture) => !control.existing[gesture.key].length)).toBe(true);
    expect((await buttonAnalysisPreview(control, read, (text) => text)).content).not.toContain("eventTypeIssues");
  });

  it("flags positive literal filters on statically targeted event triggers only", async () => {
    const f = fixture();
    f.addAutomation("fixture_triggers", {
      triggers: [
        { ...trigger, attribute: "event_type", to: "Single press" },
        { trigger: "event.received", target: { entity_id: [source] }, options: { event_type: ["Double press", "Long press"] } },
        { ...trigger, attribute: "event_type", to: ["single_press", "Mixed value"] },
        { ...trigger, attribute: "event_type", to: "{{ states('sensor.type') }}" },
        { ...trigger, attribute: "event_type", to: "Disabled trigger", enabled: false },
        { ...trigger, attribute: "event_type", not_to: "Excluded type" },
        { ...trigger, attribute: "event_type", to: "Ambiguous", entity_id: [source, secondSource] },
        { trigger: "state", entity_id: source, to: "Not an attribute filter" },
      ],
      actions: [action],
    });
    const { control } = await f.localControl();
    expect(control.eventTypeIssues).toMatchObject([{ triggerValues: ["Single press", "Double press", "Long press"], conditionValues: [] }]);
  });

  it("uses explicit trigger IDs to associate each enabled choose branch with its own event input", async () => {
    const f = fixture();
    f.raw.entities.push({ entity_id: secondSource, platform: "matter", device_id: "remote4" });
    f.raw.states.push({ entity_id: secondSource, state: "unknown", attributes: { device_class: "button", event_types: offered } });
    const from = (id: unknown) => ({ condition: "trigger", id });
    const choice = (id: unknown, state: unknown, entityId: string) => ({ conditions: [from(id), press(state, entityId)], sequence: [action] });
    const obsolete = ["Single press", "Double press", "Long press"];
    f.addAutomation("fixture_two_inputs", {
      triggers: [
        { ...trigger, id: "b3" },
        { ...trigger, entity_id: secondSource, id: "b4" },
        { ...trigger, id: "disabled", enabled: false },
      ],
      actions: [
        {
          choose: [
            ...obsolete.map((state) => choice("b3", state, source)),
            ...obsolete.map((state) => choice("b4", state, secondSource)),
            choice("b4", "Checks another source", source),
            choice(["b3", "b4"], "Ambiguous routing", source),
            choice("disabled", "Disabled route", source),
            choice("{{ event_id }}", "Dynamic route", source),
          ],
        },
      ],
    });
    const { control } = await f.localControl();
    expect(control.eventTypeIssues).toMatchObject([
      { sourceEntityId: source, automationId: "fixture_two_inputs", conditionValues: obsolete },
      { sourceEntityId: secondSource, automationId: "fixture_two_inputs", conditionValues: obsolete },
    ]);
  });

  it("keeps literal HomeKit options exact and reports only genuinely unsupported alternatives", async () => {
    const f = fixture(["Single press", "Double press", "Long press"]);
    f.raw.entities.find(({ entity_id }) => entity_id === source)!.platform = "homekit_controller";
    f.addAutomation("fixture_homekit", {
      triggers: [trigger],
      conditions: [press("Single press")],
      actions: [{ if: [press(["Double press", "Single Press"])], then: [action] }],
    });
    const { control } = await f.localControl();
    expect(control.eventTypeIssues).toBeUndefined();
    const gst = control.gestures.find((gesture) => gesture.eventEntity === source && gesture.eventType === "Single press")!;
    expect(control.existing[gst.key]).toMatchObject([{ id: "fixture_homekit", match: "exact" }]);
  });

  it("abstains from disabled, dynamic, negated, multientity and ambiguous condition paths", async () => {
    const f = fixture();
    f.addAutomation("fixture_inactive", { triggers: [trigger], conditions: [press("Inactive condition")], actions: [action] }, "off");
    f.addAutomation("fixture_multi_source", {
      triggers: [trigger, { trigger: "state", entity_id: secondSource }],
      conditions: [press("Ambiguous condition")],
      actions: [action],
    });
    f.addAutomation("fixture_unproven", {
      triggers: [trigger],
      conditions: [
        press("Dynamic {{ value }}"),
        press(["Single press", "single_press"]),
        press("Wrong entity", secondSource),
        press("Multi entity", [source, secondSource]),
        { condition: "or", conditions: [press("Disjunction"), press("single_press")] },
        { condition: "not", conditions: [press("Negated")] },
        { ...press("Disabled condition"), enabled: false },
      ],
      actions: [
        { choose: [{ conditions: [press("One disabled branch")], sequence: [action], enabled: false }] },
        { if: [press("Dynamic branch")], then: [action], enabled: "{{ is_state('switch.enabled', 'on') }}" },
        { if: [press("Disabled actions")], then: [{ ...action, enabled: false }] },
      ],
    });
    expect((await f.localControl()).control.eventTypeIssues).toBeUndefined();
  });

  it("requires complete advertised options before drawing a conclusion", async () => {
    for (const options of [undefined, [], ["single_press", 12], [...offered, "{{ dynamic }}"]]) {
      const f = fixture();
      f.raw.states.find(({ entity_id }) => entity_id === source)!.attributes!.event_types = options;
      f.addAutomation("fixture_unavailable", { triggers: [trigger], conditions: [press("Single press")], actions: [action] });
      expect((await f.localControl()).control.eventTypeIssues).toBeUndefined();
    }
  });

  it("reports disagreement between the advertised list and the retained type without using the retained type as a gesture", async () => {
    const f = fixture();
    const state = f.raw.states.find(({ entity_id }) => entity_id === source)!;
    state.state = "2026-10-26T00:00:00Z";
    Object.assign(state.attributes!, { event_type: "Double press" });
    f.addAutomation("fixture_retained_type", { triggers: [trigger], conditions: [press("Double press")], actions: [action] });
    const { control, read } = await f.localControl();
    expect(control.eventTypeIssues).toMatchObject([{ advertised: offered, conditionValues: ["Double press"], lastTypeConflicts: true }]);
    const gestures = control.gestures.filter((gesture) => gesture.eventEntity === source);
    expect(gestures.map((gesture) => gesture.eventType).sort()).toEqual([...offered].sort());
    expect(gestures.every((gesture) => !control.existing[gesture.key].length)).toBe(true);
    expect((await buttonAnalysisPreview(control, read, (text) => text)).content).not.toContain("lastTypeConflicts");

    Object.assign(state.attributes!, { event_type: "Retained private fixture text" });
    const second = (await f.localControl()).control;
    expect(second.eventTypeIssues).toMatchObject([{ lastTypeConflicts: true }]);
    expect(JSON.stringify(second)).not.toContain("Retained private fixture text");
  });

  it.each([undefined, null, "", "unknown", "unavailable", "single_press"])("does not treat %s as contradictory metadata", async (lastType) => {
    const f = fixture();
    Object.assign(f.raw.states.find(({ entity_id }) => entity_id === source)!.attributes!, { event_type: lastType });
    f.addAutomation("fixture_metadata", { triggers: [trigger], conditions: [press("Double press")], actions: [action] });
    const { control } = await f.localControl();
    expect(control.eventTypeIssues).toHaveLength(1);
    expect(control.eventTypeIssues![0].lastTypeConflicts).toBeUndefined();
  });
});
