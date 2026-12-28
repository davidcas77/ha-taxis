# The Automations page

Status: built and reviewed; first released in 0.8.3, with the sentences and the self-opening page
in 0.8.4. Not yet tried with a real Home Assistant.

One place for every automation in the home. `#automations` is the list; Go live,
Buttons, Describe and Ready-made are tabs beside it. The list reads and links; it
switches nothing and calls no new service.

## Rows

Built by `web/src/automations-data.ts` (pure) from the hierarchy plus what other
pages already read.

| Fact             | From                                                                                                                                                                                                                  |
| ---------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| on, off, unknown | the entity's state; disabled is off, restored or unreadable is unknown                                                                                                                                                |
| whose            | the config id: `taxis_draft_…` described, `taxis_buttons_` button, other `taxis_` Taxis, else yours                                                                                                                   |
| what it does     | one sentence from `shared/automation-words.ts` over the safe summary that the own-controls read returns for every automation (`summaries`, no further request). Its place is kept while it is read; search matches it |
| what it controls | shown only where there is no sentence: yours from the own-controls read (`pressed`, `unread`), Taxis from the hand-over row's outputs                                                                                 |
| last ran         | the hand-over row only                                                                                                                                                                                                |
| action           | the hand-over row: ready and off, live, interrupted, both on. Your own one that is on beside it gets Resolve too                                                                                                      |

## What it does, in words

The server summarizes each stored config into allow-listed or tightly patterned
values (`server/ha/automation-trace.ts`): no messages, templates, URLs or
tokens. Branches read "depending on the situation", templates "a custom
template", a long list "and more", a blueprint by its name and the entities in
its inputs, and an unreadable config says so. It never guesses.
Taxis' own recipes have a sentence each (`shared/recipe-words.ts`), and a button's
press is said in words (`shared/press-words.ts`). A condition on the press of the
one button that triggers is folded into When.

An automation's page shows the same words as When / Only if / Then, then one line
on the last run. The cause of a stopped run is named only when exactly one of the
automation's own conditions failed and the trace holds its value.

## Needs attention

One sentence, the first that applies: not loaded or unavailable; a hand-over
interrupted; Taxis' and yours both on for the same job; blocked; out of date; a
Health error or warning naming it (only results Health already has; the list never
starts a scan). Being off is not a problem.

An Off list of more than 10 starts closed, and opens while searching or
filtering. A disabled automation there says "Disabled in Home Assistant".

## When a read fails

The list still shows from the hierarchy, says in one line what is missing and
offers Try again. Nothing slow delays the first paint. While the hand-over or
installed state is still being read, one status line says so, because a row may
yet move to "Needs attention".

## Links

On a phone, Back from an automation returns to this page, or to the older list
when that was on screen first.

Old links keep working. `#organize/automations` opens this page,
`#organize/automations/list` the older list with names, rooms, bulk edits and the
table, `#automations/live/<id>` a row in Go live (which still asks), and
`#automations/recipes/house` the ready-made ones for the whole house.
