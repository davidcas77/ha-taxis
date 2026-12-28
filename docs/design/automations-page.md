# The Automations page

One place for every automation in the home. `#automations` is the list; Go live,
Buttons, Describe and Ready-made are tabs beside it. The list reads and links; it
switches nothing and calls no new service.

## Rows

Built by `web/src/automations-data.ts` (pure) from the hierarchy plus what other
pages already read.

| Fact             | From                                                                                                |
| ---------------- | --------------------------------------------------------------------------------------------------- |
| on, off, unknown | the entity's state; disabled is off, restored or unreadable is unknown                              |
| whose            | the config id: `taxis_draft_…` described, `taxis_buttons_` button, other `taxis_` Taxis, else yours |
| what it controls | yours: the own-controls read; Taxis: the hand-over row's outputs; otherwise "Taxis can't tell"      |
| last ran         | the hand-over row only                                                                              |
| action           | the hand-over row: ready and off, live, interrupted, both on                                        |

## Needs attention

One sentence, the first that applies: not loaded or unavailable; a hand-over
interrupted; Taxis' and yours both on for the same job; blocked; out of date; a
Health error or warning naming it (only results Health already has; the list never
starts a scan). Being off is not a problem.

## When a read fails

The list still shows from the hierarchy, says in one line what is missing and
offers Try again. Nothing slow delays the first paint.

## Links

Old links keep working. `#organize/automations` opens this page,
`#organize/automations/list` the older list with names, rooms, bulk edits and the
table, `#automations/live/<id>` a row in Go live (which still asks), and
`#automations/recipes/house` the ready-made ones for the whole house.
