# Overview

Status: built and reviewed; first released in 0.8.4. Not yet tried with a real Home Assistant.

The Overview answers two questions on about one screen: which room to work on, and what is wrong.
Detail lives in Health and on the room page.

## Layout

- Header, one line: "Overview", the room, device and active entity counts, and the read time.
- From the `lg` breakpoint two columns, about 1.45 : 1. Rooms on the left; Needs attention and Go live on the right.
- One column on a phone: Needs attention, then Rooms, then Go live.
- The Whole-house guide is a small disclosure at the bottom.

## Rooms

- A table: Room, Has, Can have, Check. One line per room (about 30px; at least 44px on touch widths). The whole row opens the room.
- Zero is a muted dash. A count that is not known is left blank.
- Order: most "can have", then most "check", then name.
- Rooms with nothing in all three fold into one line.
- A floor is named only for rooms away from the floor that holds the most rooms.
- Search matches room, id and floor, ignoring accents, and covers folded rooms. It works while the counts are loading or have failed.
- What could not be read is one short line, with its retry.

## Needs attention

- One line per item. No evidence, no boxes.
- Integrations with a problem are one disclosure: each name and how many entities it affects. The wording covers every failing entry state, not only lost connections.
- The first five priorities (three on a phone), then "N more in Health". Each opens its own finding.
- Home Assistant repairs as a count.
- A background check appears only when it has something to say: a plan; a change, failure or old observation while monitoring is on; a found pattern.
- Automatic home analysis runs only here: it can make a paid AI request, documented as happening while Overview is open.

## Health

- Three closed blocks above the table: integrations with a problem, background checks, what was checked.
- Links: `#health/finding/<row id>`, `#health/integrations`, `#health/background`. The linked part is open and in view. `#health` and `#health/<check>` keep working.
