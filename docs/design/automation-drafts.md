# Automation from a description

The user writes what they want in their own words ("when the study window stays
open for ten minutes, turn the heating off"). An AI model turns it into a draft.
Taxis checks the draft, shows it in plain words, and puts it in Changes. Nothing
reaches Home Assistant until the user applies it, and it arrives switched off.

Asked for by David, 2026-12-27, from a list of ideas taken from a video about
building a home with an AI assistant.

Status: built on 0.8.1 (98afafc) and reviewed; first released in 0.8.2. Not yet tried with a real
Home Assistant or a real AI provider.

## The rule about AI does not change

The model has no tools and no write path. It returns text. The server parses that
text into a closed structure (the _draft_ below) and refuses anything outside it.
The server, not the model, writes the Home Assistant configuration, from the
checked draft. Buttons divides the work the same way: `button_map` is checked by
`checkButtonAction` and written by `buttonConfig`.

## What the user sees

A new tab, **Describe**, after Recipes, Buttons and Go live (`#automations/describe`).

1. A text box (up to 500 characters) and a choice of one to three rooms.
2. **What will be sent**: the exact text for the provider, collapsed, as in Ask
   Taxis (see "What is sent").
3. **Make a draft** sends one request (task `planning`, the Strong tier). It is a
   paid call, so it needs this press each time and is never retried on its own.
4. The draft, in words, written by Taxis from the checked structure: _When_,
   _Only if_, _Then_, with each entity's name and id. The name the model gave it is
   shown as a name, never as a description of what it does.
5. Warnings, worked out locally: other enabled automations that control the same
   things, by name, how many automations could not be read, and entities that are
   unavailable now.
6. **Add to changes**, or **Discard**. There is no editor: the user changes the
   description and asks again.
7. Below: the installed drafts, each with its words, whether it is on, and **Turn
   on** or **Turn off** (see "Switching a draft on and off"). The page says that a
   switch made in Home Assistant itself lasts until the next restart or reload.

Without an AI provider the tab explains that and links to Settings. Installed
drafts are still listed and can still be switched.

## What is sent

The description and, for the chosen rooms only, each usable entity's id, name,
domain, device class and unit. _Usable_: enabled, not hidden, no diagnostic or
config category, and in a domain a draft can use. No states, attributes, people,
trackers, cameras or coordinates. At most 120 entities, ordered by domain and then
id; past that, the page says how many were left out and suggests fewer rooms.

The server builds the text once, redacted, from the description and the rooms. The
same string is shown, fingerprinted and sent.

Entity names and the description are untrusted. The prompt says so, but the closed
lists are what contains them.

## The draft

```ts
type AutomationDraft = {
  version: 1;
  alias: string; // 1..80 characters
  enabled: boolean;
  triggers: DraftTrigger[]; // 1..5, any of them starts it
  conditions: DraftCondition[]; // 0..5, all must hold
  actions: DraftAction[]; // 1..10, in order
  expected: string | null; // hash of the stored config; null for a new one
};
```

The model supplies only alias, triggers, conditions and actions. The server sets
the rest. `mode` is always `single`.

- Triggers: `state` (entity, `to`, optional `forSeconds` up to 86400),
  `numeric_state` (entity, `above` and/or `below`, optional `forSeconds`), `time`
  (`HH:MM`), `sun` (sunrise or sunset, offset within 180 minutes).
- Conditions: `state`, `numeric_state`, `time` (after, before, weekdays), `dark`
  and `light`. The last two are written as a state condition on `sun.sun`
  (`below_horizon`, `above_horizon`): one `sun` condition with after sunset and
  before sunrise never holds.
- Actions: `service` (service, one entity, data) and `delay` (1..3600 seconds).
  The last action can't be a delay.

`unavailable` and `unknown` are refused as values, and a `state` trigger is written
with `not_from` for both, so a device coming back does not start it. A
`numeric_state` trigger can still fire when a sensor recovers; the page says so.

### Closed lists

Narrower than the list for buttons, because nobody presses anything. Data is per
service; anything else is refused.

| Service                                    | Data                                                                                               |
| ------------------------------------------ | -------------------------------------------------------------------------------------------------- |
| light.turn_on                              | brightness_pct 1..100, color_temp_kelvin 1500..9000, transition 0..60                              |
| light.turn_off                             | transition 0..60                                                                                   |
| switch / input_boolean .turn_on, .turn_off | none                                                                                               |
| fan.turn_on, fan.turn_off                  | none                                                                                               |
| fan.set_percentage                         | percentage 0..100 (required)                                                                       |
| climate.turn_off                           | none                                                                                               |
| climate.set_hvac_mode                      | hvac_mode, one the thermostat reports (required)                                                   |
| climate.set_temperature                    | temperature within the thermostat's own min and max (required); refused when it only takes a range |
| cover.close_cover, cover.stop_cover        | none                                                                                               |
| cover.open_cover                           | none; see below                                                                                    |
| cover.set_cover_position                   | position 0..100 (required); see below                                                              |

- Opening a cover (`open_cover`, `set_cover_position`) needs a device class of
  awning, blind, curtain, shade or shutter, and is refused for a cover group and
  for a cover with no class. Three classes are looked at: the one in the
  state, the one the user chose, and the one the integration gave it. Every one that
  is there must be in the list, so a garage relabelled as a blind is still refused.
  The state already shows the user's choice, and `config/entity_registry/list` returns
  neither of the other two (checked in Home Assistant 2026.12.3), so they are read with
  `config/entity_registry/get_entries`, only for the covers a draft opens, by the route
  and again by Apply. When that read fails the draft is refused. When the integration gave none, the user's own choice counts, and the words say so ("open …, which you set as a blind"), because nothing else vouches for it. A class only in the state, with neither of the other two, is refused.
- Never: scenes and scripts (they can do anything, unlocking included), locks,
  valves, sirens, media players, notifications, other automations, and every
  service not in the table.
- A switch can drive anything, a gate relay included, and closing a cover can hurt
  someone in its way. Both are accepted, because the user reads and applies each
  draft and it arrives off. The review shows the entity id for this reason.
- Turning a thermostat off (`climate.turn_off`, or `hvac_mode` off) is allowed, and
  the review says in words that nothing then protects the room from frost.

This list is not `CONTROL_SERVICES` in `server/ha/socket.ts`, and `assertControlAction`
does not guard drafts: a draft runs inside Home Assistant, not through `act()`. The
control list is wider (locks, valves, scenes, scripts, media). A test compares the
two: every draft service and data key is in `CONTROL_SERVICES` with a range no wider
than there, or in a short list of named exceptions (`climate.turn_off`,
`transition`).

Any string with `{{`, `{%` or `{#` is refused, alias included: Home Assistant would
render it as a template.

An action may not target a Taxis helper or pause switch, nor (groups expanded) an
entity that triggers the same draft. One exception, because "when the light has been on
for 30 minutes, turn it off" is the commonest request there is: turning off what
triggers on `on`, or turning on what triggers on `off`, for a light, switch, fan or
toggle that is not a group.

**What else it starts.** A draft that switches something can start other automations,
and one of those may open a door. The draft's warnings name every switched-on
automation that a target of the draft triggers, groups expanded ("This will also start
…"). They are shown with the draft, in Changes for a new draft and for Turn on, and in
the list of installed drafts. It is a warning, not a refusal.

**Loops.** `mode: single` does not stop two automations from starting each other for
ever. `draftLoop` (pure) builds a graph over the draft, the other installed and
queued drafts, and every automation in the home: X leads to Y when something X
controls, groups expanded, is in Y's triggers. For a Taxis recipe, the blueprint's
output inputs (`HANDOVER_OUTPUTS`) are what it controls and its other entity inputs
count as triggers.

- A cycle of any length through the draft is refused when every other automation in
  it is a draft or is switched on. The refusal names them.
- When one of them is switched off, the draft is allowed with a warning that names
  it.
- Automations that can't be read (YAML), and other people's blueprints, are not in
  the graph. The warning says how many there are.
- The route uses the stored configs the reader already caches. Apply reads them again
  once per Apply, not once per draft, and only when a draft is in the list. When Home
  Assistant fails to answer for one of them at Apply, the draft is refused, not
  warned about.
- A loop through the physical world (heating, then a temperature sensor) is not
  detected. The page says so.

Every entity must be one that was sent. An invented id refuses the whole draft.

### Two checks

- `draftShapeError(draft)`: pure, no house. Structure, closed lists, ranges,
  templates, `expected === null` with `enabled` true. Used by the route,
  `validateInput` and Apply.
- `draftContextError(draft, house)`: entities exist and are enabled, cover
  classes, groups, thermostat limits, Taxis helpers, loops, services exist. Used
  by the route and by Apply on a fresh read, stored configs of the other automations
  included. Never skipped because the other passed.

## Installing

A change of kind `automation` with a new field, `draft`, exclusive with the recipe
fields and with `button_map`, applied by its own function.

- Id: `taxis_draft_` and 16 lower-case hex characters, checked by pattern, made by
  the server. The change's `alias` must equal the draft's.
- The stored `description` holds a marker and the draft as JSON (`expected` null).
  An installed draft counts as untouched when regenerating the config from that
  JSON gives what is stored. Otherwise it is listed as "Edited in Home Assistant"
  and Taxis does not touch it.
- `initial_state` follows `enabled`, as for button maps.
- **New** (`expected` null): refused when enabled, and when the id exists.
- **Update**: only `enabled`. The stored hash must equal `expected`, and
  the stored draft must equal the new one in everything but `enabled`. A client
  can't use an update to install different actions already switched on.
- Apply first rewrites the draft for entities renamed earlier in the same Apply
  (`io.renamed`), then runs both checks on fresh data, writes, and reads back the
  config and the state.
- Never deleted by Taxis. The page says where to delete it.

### Switching a draft on and off

0.8.1 can switch any automation with one press (`POST /api/control`) and through Go
live. For a draft, on and off are not the same thing.

**On goes through Changes only**, so that both checks run on fresh data.

- `POST /api/control` refuses the intent `on` when any entity asked for is an
  automation whose config id matches the draft pattern, and calls nothing, for the
  other entities of that request either. The id comes from the server's own read
  (`automationId`: the registry's unique id, or the state's `id`), never from the
  entity id, which the user can change. An automation that failed to load still has its
  unique id. One with neither was written in YAML without an id and can't be a draft.
  The answer points to the Describe tab.
- Any request that asks `on` for an automation is judged on a fresh read, as opening a
  cover is, never on `reader.lastRead()`: a draft installed a moment ago must count.
- The panel shows a draft with Off only. The server's refusal is the guard.
- Home Assistant's own page can still switch it on. Taxis can't prevent that, and the
  page says so.

**Off is never blocked**, whatever the state of the config: edited, unreadable, or
with an Apply running.

- Turn off presses `POST /api/control` with the intent `off`. It takes no Apply lock,
  reads no config, and stops running actions (`stop_actions`). No new caller of
  `act()` is added.
- "Off now" comes from the live state, never from the press alone. When the route says
  the call is slow or got no answer, the page shows that it may still happen.
- When the draft is untouched, the page then adds the change `enabled: false` to
  Changes, replacing a waiting Turn on. Until it is applied the page says "Off now. A
  restart switches it on again."
- When it was edited in Home Assistant, Taxis can't write it. The page says the same,
  and to switch it off or delete it there.

**Go live never touches a draft.** `readBody` in `server/routes/handover.ts` refuses a
draft id, `taxisItems` in `shared/handover.ts` leaves drafts out even when their
config can't be read, and a draft is never offered in `standDown`. Today every
`taxis_` automation is also left out of the row's other automations, so a draft that
drives the same lights would show nowhere. The row therefore gets a warning that
names a switched-on draft controlling the same things, with where to switch it off.

### Places that must know about `draft`

Each of these treats an automation change without `button_map` as a recipe today:

- `shared/types.ts` (ChangeFields), `shared/changes.ts` (FIELDS,
  `validateAutomation`, and the area check near line 689);
- `server/changes/recipes.ts` lines 188-193 (dispatch; `use_blueprint.path` would
  throw in the middle of an Apply) and 405-409 (other controllers of a light);
- the config baseline in `server/routes/changes.ts`, `server/changes/store.ts` and
  `server/routes/direct-settings.ts`;
- `web/src/changes.tsx` (title, field in words, `hasRecipe`, `RecipeBody`),
  `web/src/change-description.tsx` and `shared/change-description.ts` (direct
  preview and history);
- `web/src/route.ts` (`AUTOMATION_TABS`, now recipes, buttons and live, gains
  `describe`; the parser and a route constant like `GO_LIVE`), `web/src/automations.tsx`.

New in 0.8.1, or keyed on the `taxis_` prefix alone:

- `server/routes/control.ts` (the refusal above), and the panel's rows
  (`web/src/control/row.tsx`). `shared/panel.ts` lists a draft among the user's own
  automations, which is right: it is not one of the room's recipes;
- `server/routes/handover.ts` and `shared/handover.ts` (above).
  No draft id then reaches `server/changes/handover.ts`, and a test pins that. As a
  second guard `switchAutomation` in `server/changes/switch-automation.ts`, which takes
  any id, refuses to switch a draft on, before it reads or calls anything. Off stays
  allowed there;
- `readInstalled` in `server/changes/recipes.ts` and `installedFrom` in
  `server/health/assemble.ts`: a draft is not an installed recipe, and it is one of the
  "other controllers" of a light or thermostat;
- the "could not be read" refusal in `server/routes/direct-settings.ts` (line 64): an
  unreadable draft must not block an unrelated setting.

Health needs no case: `isTaxisItem` asks for a Taxis blueprint, so a draft is checked
like any automation the user wrote.

Two things change a stored config without anyone editing the draft, and a test pins
that it still counts as untouched after each: a later rename (`rewrite` replaces ids
in every string, the JSON in `description` included), and Home Assistant saving the
same content with its keys in another order or with `trigger`/`triggers` style names.

Both questions use one canonical form: keys sorted, `trigger`/`triggers`,
`condition`/`conditions`, `action`/`actions` and `platform`/`trigger`,
`service`/`action` brought to one spelling. "Untouched" compares canonical forms, and
`expected` is the hash of the canonical form, on the page and at Apply alike.

## API

- `POST /api/automation-drafts/context` `{ description, areaIds }`: the exact text,
  the number left out, and a fingerprint. Local, no provider call.
- `POST /api/automation-drafts` `{ description, areaIds, fingerprint }`: one
  provider call. Returns the draft, its words, warnings, and the change input to
  add; or a refusal with a reason. 409 when the fingerprint no longer matches. One
  request at a time. The price is estimated first and the call refused when it
  would pass the monthly cap, as in `night-route-draft.ts`.
- `GET /api/automation-drafts`: the installed ones. Reads only the configs whose
  state carries a `taxis_draft_` id.

Adding to Changes, Apply, preview and history use the existing endpoints.

## Risk

High: a new kind of automation is written to Home Assistant. Review rounds and a
check pass apply. Tests use an invented house.

## Done when

- [ ] A test per refused family: template string, invented entity, scene, script,
      lock, opening a garage, a cover group, a cover without a class, data that
      belongs to another service, self-trigger through a group, a two-draft loop, a
      loop through one of the user's automations and through a recipe. A loop with a
      switched-off automation warns and is allowed.
- [ ] A new draft can't be installed enabled, and an update can't change anything
      but `enabled`, whatever the client sends. Tested at Apply.
- [ ] What the page shows as sent is byte for byte what the provider gets.
- [ ] Apply refuses a changed or foreign config, follows a rename made in the same
      Apply, and reads back config and state.
- [ ] A mixed Apply (recipe, button map and draft) completes, and one failing draft
      does not stop the others.
- [ ] `POST /api/control` refuses `on` for a draft whatever its entity id, alone or
      among other entities, and calls nothing. `off` works for a draft that is
      untouched, edited or unreadable, and during an Apply.
- [ ] Go live: a draft id is refused, a draft never gets a row (readable or not) and
      never appears in `standDown`, and a switched-on draft on the same lights shows as
      a warning.
- [ ] `switchAutomation` with a draft id: on reads and calls nothing, off works.
- [ ] The page says "Off now" only when the live state is off, and "may still happen"
      when the call was slow.
- [ ] An unreadable draft does not block a direct setting.
- [ ] A renamed entity, and a config saved with its keys reordered or respelled, leave
      a draft untouched, and Turn on then applies.
- [ ] A draft that failed to load (unavailable, no `id` in its state) and one installed
      after the last read are both refused `on` by the control route.
- [ ] A config that can't be read during Apply refuses the draft.
- [ ] The draft services are compared with `CONTROL_SERVICES` by a test.
- [ ] A call that would pass the monthly cap makes no provider request, tested like
      `night-route-draft.test.ts`.
- [ ] The control panel and Go live behave as before for everything that is not a
      draft. The list of files that may call `act()` is unchanged.
- [ ] A garage relabelled as a blind is refused with data shaped as Home Assistant sends
      it (list without classes, state with the user's class), and so is any cover whose
      class could not be read.
- [ ] "On for 30 minutes, then off" on one light is accepted; the same with a group, or
      with a later action that turns it on again, is refused.
- [ ] A draft whose target triggers another automation says so before it is added and
      again at Turn on.
- [ ] The allowlists for sockets and REST change by one read only,
      `config/entity_registry/get_entries`, with a test. Their other tests pass unchanged.
- [ ] Changes, direct preview and history show a draft in words, and Buttons and
      Recipes behave as before.
