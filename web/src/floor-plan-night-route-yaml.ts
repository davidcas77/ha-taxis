import {
  NIGHT_ROUTE_REPORT_SECONDS,
  NIGHT_ROUTE_SUN,
  nightRouteAutomationId,
  nightRouteFields,
  validNightRouteId,
  type NightRouteEntities,
  type NightRouteField,
} from "../../shared/night-route-review.ts";

export type NightRouteLimits = { windowSeconds: number; luxThreshold: number };
export type NightRoutePolicy = NightRouteLimits & { allowAlreadyOpen: boolean };
export const DEFAULT_NIGHT_ROUTE: NightRoutePolicy = { windowSeconds: 20, luxThreshold: 20, allowAlreadyOpen: false };

export function nightRouteYaml(links: NightRouteEntities, policy: NightRoutePolicy, contactInverted: boolean): string | null {
  const fields = Object.keys(nightRouteFields) as NightRouteField[];
  if (fields.some((field) => !validNightRouteId(field, links[field])) || new Set(fields.map((field) => links[field])).size !== fields.length) return null;
  const { windowSeconds: seconds, luxThreshold, allowAlreadyOpen } = policy;
  if (![10, 20, 30].includes(seconds) || ![10, 20, 30].includes(luxThreshold)) return null;

  const { contact, motion, illuminance, strip, main, pause } = links;
  const open = contactInverted ? "off" : "on";
  const closed = contactInverted ? "on" : "off";
  const automationId = nightRouteAutomationId(strip);
  const guardedAction = `
            - condition: state
              entity_id: ${contact}
              state: "${open}"
            - condition: state
              entity_id: ${motion}
              state: "on"
            - condition: state
              entity_id: ${NIGHT_ROUTE_SUN}
              state: "below_horizon"
            - condition: state
              entity_id: ${pause}
              state: "off"
            - condition: state
              entity_id: ${main}
              state: "off"
            - condition: state
              entity_id: ${strip}
              state: "off"
            - condition: template
              value_template: >-
                {% set meter = states['${illuminance}'] %}
                {% set level = states('${illuminance}') | float(none) %}
                {{ meter is not none and level is not none
                   and state_attr('${illuminance}', 'unit_of_measurement') == 'lx'
                   and 0 <= level < ${luxThreshold}
                   and 0 <= as_timestamp(now()) - as_timestamp(meter.last_reported | default(none), 0) <= ${NIGHT_ROUTE_REPORT_SECONDS} }}
            - service: light.turn_on
              target:
                entity_id: ${strip}`;
  const alreadyOpenTrigger = allowAlreadyOpen
    ? `
    - platform: state
      entity_id: ${motion}
      from: "off"
      to: "on"
      id: already_open`
    : "";
  const alreadyOpenBranch = allowAlreadyOpen
    ? `
        - conditions:
            - condition: trigger
              id: already_open
          sequence:
            - condition: template
              value_template: >-
                {% set door = states['${contact}'] %}
                {% set now_ts = as_timestamp(now()) %}
                {{ door is not none
                   and is_state('${contact}', '${open}')
                   and as_timestamp(trigger.to_state.last_changed, 0) - as_timestamp(door.last_changed, 0) > ${seconds}
                   and 0 <= now_ts - as_timestamp(door.last_reported | default(none), 0) <= ${NIGHT_ROUTE_REPORT_SECONDS} }}${guardedAction}`
    : "";

  return `# Review this automations.yaml entry with the Home Assistant owner.
# Starts disabled. Keep one controller for the strip and check configuration before enabling.
- id: ${automationId}
  alias: "Taxis night route ${strip.slice("light.".length).replaceAll("_", " ")}"
  description: "Turn on one strip after nighttime motion through the chosen doorway."
  initial_state: false
  mode: parallel
  max: 4
  trigger:
    - platform: state
      entity_id: ${contact}
      from: "${closed}"
      to: "${open}"
      id: recent_entry${alreadyOpenTrigger}
  action:
    - choose:
        - conditions:
            - condition: trigger
              id: recent_entry
          sequence:
            - wait_for_trigger:
                - platform: state
                  entity_id: ${motion}
                  from: "off"
                  to: "on"
              timeout: ${seconds}
              continue_on_timeout: false
            - condition: template
              value_template: >-
                {% set door = states['${contact}'] %}
                {{ door is not none
                   and is_state('${contact}', '${open}')
                   and door.last_changed == trigger.to_state.last_changed
                   and 0 <= (wait.trigger.to_state.last_changed - door.last_changed).total_seconds() <= ${seconds} }}${guardedAction}${alreadyOpenBranch}
      default:
        - stop: "Requires a verified route trigger"
`;
}
