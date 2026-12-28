# Go live

How a room moves from the automations its owner already has to the one Taxis
made, and back again.

## The problem

Taxis could install a recipe's automation, but nothing helped anyone start using
it. Someone who already has automations for a room ends up with two sets. If both
are on they fight over the same lights, so the Taxis one stays off, sometimes for
months, while the Recipes page calls it "Installed". `controlledBy` warns about
the overlap and offers no way out of it.

## What the user sees

**Home** starts with how many Taxis automations are live ("3 of 12 live") and a
button that opens the page below.

**`#automations/live`**, titled "Go live", lists every automation Taxis has made:

- **Ready**: off, with nothing in the way. _Review_ opens the hand-over.
- **Blocked**: something it needs is missing. The reason is stated.
- **Live**: on, with when it last ran, and _Hand back_.
- **Ready to install**: recipes that fit a room and are not installed yet, with
  the existing _Add to changes_.

The hand-over review states three things before anything is written:

1. what is switched on (the Taxis automation);
2. what is switched off: the user's automations that do the same job, each with a
   checkbox;
3. what is different: the entities the user's automations look at that the Taxis
   one does not, and the things they control that it does not.

_Hand back_ switches the Taxis automation off, and switches on exactly the
automations that going live switched off.

## Switching an automation

An automation is switched with `automation.turn_on` or `automation.turn_off`, sent
through `act()` (see [the decision](../decisions/2026-12-28-no-control-panel.md)),
and only when someone presses Go live or Hand back. The result is checked by
reading the state again. This works for automations written in YAML too, and the
state survives a restart.

An automation whose config has its own `initial_state` is switched back by the next
restart. The review names it.

The first design saved the config twice, with and then without `initial_state`, to
avoid calling a service. It worked on a real Home Assistant (2026.12.2), but a
failure between the two saves would have left the user's config changed. It was
dropped on 2026-12-27, when the rule about calling services changed.

## Order, failure and undo

- Going live switches the user's automations off first, then the Taxis one on. A
  room is briefly without automation, and never has two at once.
- If any step fails, what was already switched is switched back, and the result
  says what happened to each automation.
- Handing back is the reverse: the Taxis one off first, then the user's on.
- The record (which automations) is saved **before** the first switch, as `switching`. If the app stops half-way, the page
  shows the hand-over as interrupted and offers _Hand back_.
- An automation can cover two rooms. Handing one room back does not switch it on
  while another live hand-over still has it switched off, and the result says so.
- Both actions take the Apply lock, so they never run alongside an Apply.
- The review carries a token over the configs and states it was made from. If
  they changed since, the server refuses with 409 and the page reviews again.

## Which automations do the same job

Compare what each automation **controls** (the targets of its actions, with
groups expanded and scripts and scenes followed) with the outputs of the Taxis
automation (its blueprint inputs that are controlled, not read).

| Match      | When                                                     | Checkbox                                          |
| ---------- | -------------------------------------------------------- | ------------------------------------------------- |
| `same-job` | shares an output, started by motion, presence or a timer | on                                                |
| `button`   | shares an output, only started by a button or remote     | not offered: a manual control should keep working |
| `unsure`   | shares an output, started by anything else               | off                                               |

For recipes that are not about lights, a non-button automation that shares an
output is `same-job` when a state, numeric state, time, sun, template, motion or
timer trigger starts it: a thermostat schedule and Area climate do the same job.
A state trigger on something a person presses does not count (a `binary_sensor`
without a device class, an `input_boolean`, `input_button`, `button`, `switch`, or
a `sensor` ending in `_click` or `_button`): that match is `unsure`.
`entity_id: all` controls every entity of the domain. Such an automation is
`unsure` whatever starts it, unless only presses do: then `button`.
Buttons include MQTT `.../action` topics, `event.*` and `sensor.*_action`
entities, and device events such as `zha_event`.

Someone else's blueprint is judged by its inputs, targets (area, device, floor,
label) included, also when a plain input value is exactly such an id. It is
`unsure`, or `same-job` for a light recipe when it is given a motion or presence
sensor.

Where Taxis can't see a target (an unreadable automation, script or scene, or a
template), it asks Home Assistant what uses the outputs, and also counts an
unreadable script or scene in the same room. Those are `unsure`. Automations in
the room that stay invisible are named in a warning, and so is someone else's
blueprint there that is on and reaches none of the outputs.

A disabled step or trigger counts for nothing. An automation that is already off
is listed as already off and is not touched.

## What blocks, and what only warns

Blocks: the Taxis automation can't be loaded (`unavailable`), its config can't be
read, or an entity it uses does not exist.

Warns: an entity it uses is `unavailable` or `unknown`; the room's pause switch is
on, so it would do nothing; an automation sets its own `initial_state`; a change for
this automation is waiting in Changes.

## API

- `GET /api/handover` returns the rows. Read-only.
- `POST /api/handover` with `{ action: "go-live", automationId, standDown, token }`
  or `{ action: "hand-back", automationId }`.

`automationId` must be an automation Taxis made. `standDown` may only name
automations the review listed, never a `button` one and never a Taxis one.
