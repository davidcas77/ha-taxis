// An automation's safe projection (and one run of it) in plain words. Pure. It
// says what the facts show and nothing more: what can't be read is called so.
import type {
  AutomationAction,
  AutomationCondition,
  AutomationConfiguration,
  AutomationRun,
  AutomationRunStep,
  AutomationTarget,
  AutomationTrigger,
} from "./automation-explanation.ts";
import { PRESS_NOUN, PRESS_VERB, buttonOf, pressOf } from "./press-words.ts";
import { RECIPE_WORDS } from "./recipe-words.ts";
import type { Hierarchy } from "./types.ts";

export type Named = { name: string; domain?: string; deviceClass?: string | null; unit?: string | null };
export type Lookup = (target: AutomationTarget) => Named | undefined;
// Words with the things they name, so that a page can link them.
export type Phrase = (string | { target: AutomationTarget; name: string })[];
export type AutomationWords = { when: Phrase[]; onlyIf: Phrase[]; then: Phrase[]; note: Phrase | null; sentence: string };

export const UNREADABLE = "Taxis can't read what this automation does.";
const UNNAMED = "something Taxis can't name";
const SHOWN = 3;
const SHORT_CONDITIONS = 60;

export const plain = (phrase: Phrase): string => phrase.map((part) => (typeof part === "string" ? part : part.name)).join("");

export function hierarchyLookup(h: Hierarchy): Lookup {
  return ({ kind, id }) => {
    if (kind === "entity") return Object.hasOwn(h.entities, id) ? h.entities[id] : undefined;
    if (kind === "floor") return h.floors.find((floor) => floor.id === id);
    const map = { area: h.areas, device: h.devices, label: h.labels }[kind];
    return Object.hasOwn(map, id) ? map[id] : undefined;
  };
}

const ref = (target: AutomationTarget, look: Lookup): Phrase[number] => {
  const name = look(target)?.name;
  return name ? { target, name } : UNNAMED;
};
const entity = (id: string): AutomationTarget => ({ kind: "entity", id });

function listed(items: Phrase[], last: string): Phrase {
  return items.flatMap((item, index) => [...(index === 0 ? [] : [index === items.length - 1 ? ` ${last} ` : ", "]), ...item]);
}

function names(targets: AutomationTarget[], look: Lookup, last = "and"): Phrase {
  if (!targets.length) return [UNNAMED];
  const shown = targets.slice(0, targets.length > SHOWN + 1 ? SHOWN : targets.length).map((target) => [ref(target, look)]);
  if (shown.length < targets.length) shown.push([`${targets.length - shown.length} more`]);
  return listed(shown, last);
}

const quoted = (values: string[]) => values.map((value) => `“${value}”`).join(" or ");
const humanize = (value: string) => value.replaceAll(/[._]/g, " ");

export function duration(seconds: number): string {
  const whole = Math.round(Math.abs(seconds));
  const parts = (
    [
      [Math.floor(whole / 3600), "hour"],
      [Math.floor(whole / 60) % 60, "minute"],
      [whole % 60, "second"],
    ] as const
  ).flatMap(([n, unit]) => (n ? [`${n} ${unit}${n === 1 ? "" : "s"}`] : []));
  return parts.join(" ") || "less than a second";
}

const OPENINGS = new Set(["door", "window", "garage_door", "opening"]);

// What a state is called for this kind of thing: [becoming it, being it].
function stateWords(value: string, named: Named | undefined): [string, string] | null {
  const opening = named?.domain === "binary_sensor" && named.deviceClass && OPENINGS.has(named.deviceClass);
  const known: Record<string, [string, string]> = {
    on: opening ? ["opens", "open"] : ["turns on", "on"],
    off: opening ? ["closes", "closed"] : ["turns off", "off"],
    open: ["opens", "open"],
    closed: ["closes", "closed"],
    locked: ["locks", "locked"],
    unlocked: ["unlocks", "unlocked"],
    home: ["arrives home", "at home"],
    not_home: ["leaves home", "away"],
    unavailable: ["becomes unavailable", "unavailable"],
    unknown: ["becomes unknown", "unknown"],
    idle: ["becomes idle", "idle"],
    active: ["becomes active", "active"],
    paused: ["is paused", "paused"],
  };
  return Object.hasOwn(known, value) ? known[value] : null;
}

const measured = (value: number, unit: string | null | undefined) => `${value}${unit ? ` ${unit}` : ""}`;

function limitWords(node: { above?: number | null; below?: number | null; aboveOf?: string; belowOf?: string }, unit: string | null | undefined, look: Lookup) {
  const side = (value: number | null | undefined, of: string | undefined): Phrase | null =>
    value !== null && value !== undefined ? [measured(value, unit)] : of ? ["the value of ", ref(entity(of), look)] : null;
  return { above: side(node.above, node.aboveOf), below: side(node.below, node.belowOf) };
}

// The unit and the subject of a reading: "Hall lux", "the brightness of Lamp".
function subject(targets: AutomationTarget[], attribute: string | undefined, look: Lookup, last: string) {
  const who = names(targets, look, last);
  const named = targets.length === 1 ? look(targets[0]) : undefined;
  return { who: attribute ? [`the ${humanize(attribute)} of `, ...who] : who, named, unit: attribute ? null : named?.unit };
}

const offsetWords = (offset: number | undefined, event: string) => (offset ? `${duration(offset)} ${offset < 0 ? "before" : "after"} ${event}` : event);

// "Desk remote button 1 is pressed once". An unknown press is quoted, unless the
// thing is not a button.
function pressed(targets: AutomationTarget[], values: string[], look: Lookup): Phrase {
  const who = names(targets, look, "or");
  const known = values.map(pressOf);
  if (known.every((value) => value !== null)) {
    const which = new Set(known.map((value) => value!.which));
    const button = which.size === 1 && known[0]!.which ? [buttonOf(known[0]!.which)] : [];
    const verbs = [...new Set(known.map((value) => PRESS_VERB[value!.press]))];
    return [...button, ...who, ` ${verbs.join(" or ").replaceAll(" or is ", " or ")}`];
  }
  const deviceClass = targets.length === 1 ? look(targets[0])?.deviceClass : null;
  return !deviceClass || deviceClass === "button" || deviceClass === "doorbell"
    ? [...who, ` is pressed (${quoted(values)})`]
    : [...who, ` reports ${quoted(values)}`];
}

// The press of a device trigger, from its type ("remote_button_short_press") or,
// for a plain "action", from its subtype ("single").
function devicePress(t: AutomationTrigger, look: Lookup): Phrase | null {
  const type = t.type ?? "";
  if (type === "action" && t.subtype) return pressed(t.targets, [t.subtype], look);
  const known = pressOf(type);
  if (!known) return null;
  const which = t.subtype?.replace(/^button_/, "").replaceAll("_", " ");
  return [...(which ? [buttonOf(which)] : []), ...names(t.targets, look, "or"), ` ${PRESS_VERB[known.press]}`];
}

// A condition on the last press of the very button whose use starts it says which
// press starts it. Only when every trigger is that button and the condition is
// one of the automation's own.
function pressCondition(config: AutomationConfiguration): { condition: AutomationCondition; values: string[] } | null {
  const [first] = config.triggers;
  const id = first?.targets.length === 1 && first.targets[0].kind === "entity" ? first.targets[0].id : null;
  if (!id?.startsWith("event.")) return null;
  const same = (targets: AutomationTarget[]) => targets.length === 1 && targets[0].id === id;
  if (!config.triggers.every((t) => t.kind === "state" && same(t.targets) && !t.to && !t.from && !t.for && !t.attribute && !t.template && !t.hidden))
    return null;
  for (const condition of config.conditions) {
    const values = condition.states ?? (condition.state === null ? [] : [condition.state]);
    if (
      condition.kind === "state" &&
      condition.attribute === "event_type" &&
      same(condition.targets) &&
      values.length &&
      !condition.for &&
      !condition.template &&
      !condition.hidden
    )
      return { condition, values };
  }
  return null;
}

function triggerWords(t: AutomationTrigger, look: Lookup): Phrase {
  const { who, named, unit } = subject(t.targets, t.attribute, look, "or");
  const held = t.for ? ` for ${duration(t.for)}` : "";
  const custom = t.template ? " (with a custom template)" : "";
  switch (t.kind) {
    case "state": {
      if (named?.domain === "event" && !t.to) return [...who, " is used"];
      if (t.attribute === "event_type" && t.to) return pressed(t.targets, t.to, look);
      // An action sensor of a button reports the press as its state.
      if (t.to && !t.for && !t.attribute && (named?.domain === "sensor" || named?.domain === "event") && t.to.every((value) => pressOf(value)))
        return pressed(t.targets, t.to, look);
      if (t.to) {
        const known = t.to.map((value) => stateWords(value, named));
        if (known.every((word) => word !== null)) {
          const verbs = known.map((word) => word![t.for ? 1 : 0]).join(" or ");
          return [...who, t.for ? ` has been ${verbs}${held}` : ` ${verbs}`];
        }
        return [...who, t.for ? ` has been ${quoted(t.to)}${held}` : ` changes to ${quoted(t.to)}`];
      }
      if (t.from) return [...who, ` stops being ${t.from.map((value) => stateWords(value, named)?.[1] ?? `“${value}”`).join(" or ")}${held}`];
      if (t.template) return [...who, " changes to what a custom template says"];
      if (t.hidden) return [...who, " changes to a specific value"];
      return [...who, t.for ? ` has not changed${held}` : " changes"];
    }
    case "numeric_state": {
      const { above, below } = limitWords(t, unit, look);
      const stays = t.for ? ` and stays there${held}` : "";
      if (t.template) return [...who, " meets a custom template"];
      if (above && below) return [...who, " goes between ", ...above, " and ", ...below, stays];
      if (below) return [...who, " drops below ", ...below, stays];
      if (above) return [...who, " goes above ", ...above, stays];
      return [...who, " crosses a set value"];
    }
    case "time": {
      const times: Phrase[] = [...(t.at ?? []).map((at) => [`it is ${at}`]), ...t.targets.map((target) => ["it is the time set in ", ref(target, look)])];
      return times.length ? listed(times, "or") : ["a set time comes"];
    }
    case "time_pattern":
      return ["a repeating time comes round"];
    case "sun":
      return t.event === "sunrise" || t.event === "sunset" ? [`it is ${offsetWords(t.offset, t.event)}`] : ["the sun reaches a set point"];
    case "homeassistant":
      return [t.event === "shutdown" ? "Home Assistant stops" : "Home Assistant starts"];
    case "event":
      if (!t.eventType) return ["a Home Assistant event happens"];
      if (/zha_event|deconz_event|hue_event|button|click|value_notification/.test(t.eventType)) {
        const known = t.value ? pressOf(t.value) : null;
        if (known) return [`a button or remote ${PRESS_VERB[known.press]}`];
        return [`a button or remote is used${t.value ? ` (“${t.value}”)` : ""}`];
      }
      return [`the event “${t.eventType}” happens${t.value ? ` with “${t.value}”` : ""}`];
    case "device": {
      const type = t.type ?? "";
      if (type === "turned_on" || type === "turned_off") return [...who, type === "turned_on" ? " turns on" : " turns off"];
      const press = devicePress(t, look);
      if (press) return press;
      const what = [type === "action" ? "" : humanize(type), t.subtype ? humanize(t.subtype) : ""].filter(Boolean).join(" ");
      return [...names(t.targets, look, "or"), what ? `: ${what}` : " reports something"];
    }
    case "zone":
      return [...who, t.event === "leave" ? " leaves " : " enters ", t.zone ? ref(entity(t.zone), look) : "a zone"];
    case "template":
      return ["a custom template becomes true"];
    case "mqtt":
      return ["an MQTT message arrives"];
    case "webhook":
      return ["a webhook is called"];
    case "tag":
      return ["a tag is scanned"];
    case "calendar":
      return ["a calendar event starts or ends"];
    case "conversation":
      return ["a sentence is said to Assist"];
    case "persistent_notification":
      return ["a notification changes"];
    default: {
      const what = t.kind === "other" ? "a trigger Taxis can't read fires" : `a “${humanize(t.kind)}” trigger fires`;
      return t.targets.length ? [...names(t.targets, look, "or"), `: ${what}${custom}`] : [`${what}${custom}`];
    }
  }
}

// Null when it says nothing of its own (which trigger started the run).
function conditionWords(c: AutomationCondition, look: Lookup): Phrase | null {
  const { who, named, unit } = subject(c.targets, c.attribute, look, "and");
  const many = c.targets.length > 1;
  const is = many ? " are " : " is ";
  switch (c.kind) {
    case "trigger":
      return null;
    case "template":
      return ["a custom template is true"];
    case "state": {
      const values = c.states ?? (c.state === null ? [] : [c.state]);
      if (c.template) return [...who, is, "what a custom template says"];
      if (!values.length || c.hidden) return [...who, is, "a specific value"];
      if (c.attribute === "event_type") return [...names(c.targets, look), ` last reported ${quoted(values)}`];
      const text = values.map((value) => stateWords(value, named)?.[1] ?? `“${value}”`).join(" or ");
      return c.for ? [...who, many ? " have been " : " has been ", `${text} for ${duration(c.for)}`] : [...who, is, text];
    }
    case "numeric_state": {
      const { above, below } = limitWords(c, unit, look);
      if (c.template) return [...who, is, "as a custom template says"];
      if (above && below) return [...who, is, "between ", ...above, " and ", ...below];
      if (below) return [...who, is, "below ", ...below];
      if (above) return [...who, is, "above ", ...above];
      return [...who, is, "in a set range"];
    }
    case "time": {
      const time = (value: string): Phrase => (value.includes(".") ? ["the time set in ", ref(entity(value), look)] : [value]);
      const parts: Phrase[] = [];
      if (c.after) parts.push(["after ", ...time(c.after)]);
      if (c.before) parts.push(["before ", ...time(c.before)]);
      const days = c.weekdays?.map((day) => day[0].toUpperCase() + day.slice(1)).join(", ");
      if (!parts.length && !days) return ["the time is right"];
      return ["it is ", ...listed(parts, "and"), ...(days ? [`${parts.length ? " " : ""}on ${days}`] : [])];
    }
    case "sun": {
      const parts = [c.after && `after ${offsetWords(c.afterOffset, c.after)}`, c.before && `before ${offsetWords(c.beforeOffset, c.before)}`].filter(Boolean);
      return [parts.length ? `it is ${parts.join(" and ")}` : "the sun is where it should be"];
    }
    case "zone":
      return [...who, is, "in ", c.zone ? ref(entity(c.zone), look) : "a zone"];
    case "device": {
      const on = c.type?.replace(/^is_/, "");
      const word = on ? stateWords(on, named) : null;
      return word ? [...who, is, word[1]] : [...names(c.targets, look), c.type ? ` passes the check “${humanize(c.type)}”` : " passes a device check"];
    }
    case "and": {
      const children = (c.children ?? []).flatMap((child) => {
        const words = conditionWords(child, look);
        return words ? [words] : [];
      });
      if (!children.length) return null;
      return children.length <= 2 ? listed(children, "and") : [`${children.length} conditions are all met`];
    }
    case "or":
    case "not": {
      const all = c.children ?? [];
      const children = all.flatMap((child) => {
        const words = conditionWords(child, look);
        return words ? [words] : [];
      });
      // Every one must be sayable: a part left out would change the meaning.
      if (children.length === all.length && children.length && children.length <= 2) {
        const joined = listed(children, "or");
        return c.kind === "not" ? ["it is not the case that ", ...joined] : children.length > 1 ? ["either ", ...joined] : joined;
      }
      return [c.kind === "or" ? `one of ${all.length} conditions is met` : `${all.length} conditions are not met`];
    }
    default:
      return [c.kind === "other" ? "a condition Taxis can't read is met" : `a “${humanize(c.kind)}” check passes`];
  }
}

// [before the targets, after them]. "" targets are services that name nothing.
const VERBS: Record<string, [string, string?]> = {
  turn_on: ["turn on "],
  turn_off: ["turn off "],
  toggle: ["switch ", " on or off"],
  "scene.turn_on": ["activate "],
  "script.turn_on": ["run "],
  "script.turn_off": ["stop "],
  "automation.turn_on": ["enable "],
  "automation.turn_off": ["disable "],
  "automation.trigger": ["run "],
  "timer.start": ["start "],
  "timer.cancel": ["cancel "],
  "timer.pause": ["pause "],
  "timer.finish": ["finish "],
  "cover.open_cover": ["open "],
  "cover.close_cover": ["close "],
  "cover.stop_cover": ["stop "],
  "cover.set_cover_position": ["move "],
  "valve.open_valve": ["open "],
  "valve.close_valve": ["close "],
  "lock.lock": ["lock "],
  "lock.unlock": ["unlock "],
  "climate.set_temperature": ["set the temperature of "],
  "climate.set_hvac_mode": ["set the mode of "],
  "climate.set_preset_mode": ["set the preset of "],
  "fan.set_percentage": ["set the speed of "],
  "media_player.media_play": ["play on "],
  "media_player.media_pause": ["pause "],
  "media_player.media_stop": ["stop "],
  "media_player.volume_set": ["set the volume of "],
  "media_player.play_media": ["play something on "],
  "vacuum.start": ["start "],
  "vacuum.return_to_base": ["send ", " back to its dock"],
  "button.press": ["press "],
  "input_button.press": ["press "],
  "number.set_value": ["set "],
  "input_number.set_value": ["set "],
  "input_text.set_value": ["set "],
  "input_datetime.set_datetime": ["set "],
  "select.select_option": ["choose an option in "],
  "input_select.select_option": ["choose an option in "],
  "counter.increment": ["add one to "],
  "counter.decrement": ["take one from "],
  "counter.reset": ["reset "],
};
const WITHOUT_TARGET: Record<string, string> = {
  "persistent_notification.create": "show a notification in Home Assistant",
  "persistent_notification.dismiss": "dismiss a notification",
  "logbook.log": "write a log entry",
};

export function actionWords(action: Pick<AutomationAction, "service" | "targets" | "all" | "template" | "other">, look: Lookup): Phrase {
  const { service, targets } = action;
  if (service === "template") return ["do what a custom template picks"];
  const [domain, name] = service.split(".");
  if (domain === "notify") return ["send a notification"];
  if (domain === "tts") return ["speak a message"];
  if (Object.hasOwn(WITHOUT_TARGET, service)) return [WITHOUT_TARGET[service]];
  if (domain === "script" && !["turn_on", "turn_off", "toggle", "reload"].includes(name)) {
    const script = entity(service);
    return look(script) ? ["run ", ref(script, look)] : ["run a script"];
  }
  const verb = Object.hasOwn(VERBS, service) ? VERBS[service] : Object.hasOwn(VERBS, name) ? VERBS[name] : null;
  let who: Phrase;
  if (action.all) who = [domain === "homeassistant" ? "everything" : `all ${humanize(domain)}${domain === "switch" ? "es" : "s"}`];
  else if (!targets.length) who = [action.template ? `${UNNAMED} (chosen by a custom template)` : UNNAMED];
  else {
    const areas = targets.every((target) => target.kind === "area" || target.kind === "floor");
    const labels = targets.every((target) => target.kind === "label");
    const things = domain === "homeassistant" ? "everything" : `the ${humanize(domain)}${domain === "switch" ? "es" : "s"}`;
    who = [...(areas ? [`${things} in `] : labels ? [`${things} labelled `] : []), ...names(targets, look)];
    if (action.other || action.template) who.push(" and more that Taxis can't name");
  }
  return verb ? [verb[0], ...who, verb[1] ?? ""] : [`run ${service} on `, ...who];
}

const unique = (phrases: Phrase[]) => [...new Map(phrases.map((phrase) => [plain(phrase), phrase])).values()];
const capital = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function describeAutomation(config: AutomationConfiguration | null, look: Lookup): AutomationWords {
  const none = (note: string): AutomationWords => ({ when: [], onlyIf: [], then: [], note: [note], sentence: note });
  if (!config) return none(UNREADABLE);
  if (config.recipe && !config.triggers.length && !config.actions.length) {
    const targets = config.recipeTargets ?? [];
    const then = RECIPE_WORDS[config.recipe].say(targets.length ? names(targets, look) : null);
    return { when: [], onlyIf: [], then: [], note: then, sentence: plain(then) };
  }
  if (config.blueprint && !config.triggers.length && !config.actions.length) {
    const what = config.blueprintName ? `the blueprint “${config.blueprintName}”` : "a blueprint";
    const targets = config.blueprintTargets ?? [];
    const then: Phrase = [`Uses ${what}`, ...(targets.length ? [", with ", ...names(targets, look)] : []), "."];
    return { when: [], onlyIf: [], then: [], note: then, sentence: plain(then) };
  }
  if (!config.triggers.length && !config.actions.length) return none(UNREADABLE);

  const more = (list: unknown[]): Phrase[] => (config.limited && list.length >= 16 ? [["and more"]] : []);
  const press = pressCondition(config);
  const when = unique(config.triggers.map((trigger) => (press ? pressed(trigger.targets, press.values, look) : triggerWords(trigger, look))));
  const onlyIf = unique(
    config.conditions.flatMap((condition) => {
      if (condition === press?.condition) return [];
      const words = conditionWords(condition, look);
      return words ? [words] : [];
    }),
  );
  const steps = (list: AutomationAction[]) => unique(list.map((a) => [...(a.waits ? ["after a wait, "] : []), ...actionWords(a, look)]));
  const always = steps(config.actions.filter((action) => !action.branch));
  const sometimes = steps(config.actions.filter((action) => action.branch));
  const then = [...always, ...(sometimes.length ? [["depending on the situation, ", ...listed(sometimes, "or")]] : [])];

  const first = when.length > 2 ? `${plain(when[0])} or ${when.length - 1} other things happen` : when.map(plain).join(" or ");
  const short = onlyIf.map(plain).join(" and ");
  const conditions = !onlyIf.length
    ? ""
    : onlyIf.length <= 2 && short.length <= SHORT_CONDITIONS
      ? `, if ${short}`
      : `, if ${onlyIf.length === 1 ? "a condition is" : `${onlyIf.length} conditions are`} met`;
  const done = then.slice(0, SHOWN).map(plain);
  if (then.length > SHOWN || more(config.actions).length) done.push("and more");
  const does = done.join(", ");
  const sentence = !then.length
    ? `When ${first}${conditions}, Taxis can't tell what it does.`
    : !when.length
      ? `Taxis can't tell what starts it. When it runs${conditions}: ${does}.`
      : `When ${first}${conditions}, ${does}.`;

  return {
    when: [...when, ...more(config.triggers)],
    onlyIf: [...onlyIf, ...more(config.conditions)],
    then: [...then, ...more(config.actions)].map((phrase) => (typeof phrase[0] === "string" ? [capital(phrase[0]), ...phrase.slice(1)] : phrase)),
    note: null,
    sentence: capital(sentence),
  };
}

type ConditionStep = Extract<AutomationRunStep, { kind: "condition" }>;

// Why a condition stopped the run, when exactly one of the automation's own
// conditions failed and the record holds its value.
function cause(steps: AutomationRunStep[], look: Lookup): string | null {
  const failed = steps.filter((step): step is ConditionStep => step.kind === "condition" && step.passed === false);
  const own = failed.filter((step) => /^condition\/\d+(\/entity_id\/\d+)?$/.test(step.path));
  if (own.length !== failed.length || new Set(own.map((step) => step.path.split("/")[1])).size !== 1) return null;
  const step = own.find((item) => item.reading || item.state) ?? own[0];
  if (!step.entityId) return null;
  const named = look(entity(step.entityId));
  if (!named) return null;
  if (step.reading) {
    const { value, above, below, unit } = step.reading;
    const needs = [above === null ? null : `more than ${measured(above, unit)}`, below === null ? null : `less than ${measured(below, unit)}`]
      .filter(Boolean)
      .join(" and ");
    return `${named.name} was ${measured(value, unit)} and it needs ${needs}`;
  }
  if (step.state) {
    const { actual, wanted, attribute } = step.state;
    const was = attribute === "event_type" ? pressOf(actual) : null;
    const needed = was && pressOf(wanted);
    if (was && needed && was.press !== needed.press) return `it was ${PRESS_NOUN[was.press]} and it needs ${PRESS_NOUN[needed.press]}`;
    const word = (value: string) => (attribute ? `“${value}”` : (stateWords(value, named)?.[1] ?? `“${value}”`));
    const who = attribute ? `the ${humanize(attribute)} of ${named.name}` : named.name;
    return `${who} was ${word(actual)} and it needs it to be ${word(wanted)}`;
  }
  return `the check on ${named.name} did not pass`;
}

// What one recorded run did, after its date: "it ran and …".
export function runWords(run: AutomationRun, look: Lookup): string {
  const sent = (status: string) =>
    unique(
      run.steps.flatMap((step) =>
        step.kind === "action" && step.service && step.status === status
          ? [actionWords({ service: step.service, targets: step.targets, ...(step.otherTargets && step.targets.length ? { other: true } : {}) }, look)]
          : [],
      ),
    )
      .map(plain)
      .join(", ");
  switch (run.outcome) {
    case "condition_failed": {
      const why = cause(run.steps, look);
      const done = sent("sent") || sent("attempted");
      if (done) return `it stopped at a condition${why ? `, because ${why}` : ""}. Before that: ${done}.`;
      return why ? `it started, but did nothing, because ${why}.` : "it started, but stopped because a condition was not met.";
    }
    case "finished": {
      const done = sent("sent");
      return done ? `it ran and Home Assistant sent: ${done}.` : "it ran to the end. The record does not show a command it sent.";
    }
    case "error": {
      const failed = sent("error");
      return failed ? `it ran, and Home Assistant reported an error for: ${failed}.` : "it ran into an error.";
    }
    case "busy":
      return "it did not run again, because it was already running.";
    case "not_triggered":
      return "it did not start.";
    case "running":
      return "it is still running.";
    case "cancelled":
      return "it was cancelled before it finished.";
    case "aborted":
      return "it stopped before the end.";
    default:
      return "Taxis can't tell how it ended.";
  }
}
