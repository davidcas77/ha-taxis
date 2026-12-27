# Control panel

Decided 2026-12-27 by David: "besides the organizer of entities and automations,
make this the home assistant control panel every user wants".

## The idea

A Home Assistant dashboard has to be built and kept up by hand. Taxis already knows
the floors, the rooms, what each light is for, which sensors matter and which
automations run where. So its panel builds itself, stays right when a device moves,
and shows control and automation in the same place.

Three promises, in this order:

1. **It works the moment it opens.** No setup, no cards, no YAML.
2. **It is fast and live.** A press answers at once, and a change made anywhere
   shows within a second.
3. **It says who is in charge.** Every room shows whether its automations are
   running, paused, or not there.

## The rule about services

Until now Taxis never called a service. The rule is now:

> Taxis calls a service only when someone presses a control, and only from a fixed
> list. Nothing it does by itself, and no AI, can act on the house.

It is enforced in one place, `act()` in `server/ha/socket.ts`, with its own guard and
table, apart from the read and write lists:

- a known `domain.service` pair, entity ids of that same domain, at most 100 of them,
  and only the listed data keys, each checked;
- never an area, device, floor or label as the target, so what is acted on is always
  what the page showed;
- never `homeassistant.*`, shell, reload, restart, or `automation.trigger`.

Two callers only: the control route, and Go live. The AI, Jev, Health, the monitor
and Apply have no access to it, and a test keeps it so.

The page never sends a service name. It sends an **intent**, and the server turns it
into a service after checking the entity exists and is enabled:

| Domain                | Intents                                                               |
| --------------------- | --------------------------------------------------------------------- |
| light                 | on, off, brightness (1 to 100), kelvin (within the light's own range) |
| switch, input_boolean | on, off                                                               |
| fan                   | on, off, percentage                                                   |
| humidifier            | on, off                                                               |
| cover                 | open, close, stop, position                                           |
| climate               | temperature (within min and max), mode (one the thermostat offers)    |
| media_player          | on, off, play_pause, next, previous, volume                           |
| lock                  | lock, unlock\*                                                        |
| valve                 | open\*, close                                                         |
| vacuum                | start, pause, dock                                                    |
| scene, script         | run                                                                   |
| input_button          | press                                                                 |
| automation            | on, off                                                               |

\* and opening a cover of class garage, gate or door: the page asks first, and the
server refuses without `confirmed: true`.

Anything else is shown as state only. An alarm panel needs a code, so it links to
Home Assistant.

## Live state

The server keeps one `subscribe_entities` subscription on the Home Assistant
connection while a page is open, holds the current states, and streams them to the
page as Server-Sent Events (`GET /api/live`): first everything, then only what
changed, joined over 100 ms. It asks for no list of entity ids, so Home Assistant
sends every entity, also ones that appear later (after a restart it loads them one
by one). Disabled entities have no state there. The page reconnects by itself, and says so when what it
shows may be old. When the last page closes the subscription ends.

Attributes are cut to what the panel draws. Tokens such as `entity_picture` and
`access_token` never leave the server.

A press shows its result at once. If Home Assistant hasn't confirmed it within five
seconds, or refuses, the control goes back and says why.

## The page

`#control` is what Taxis opens with. The page that used to be Home is **Overview**.

**The house**, at the top: who is home, lights on (press for the list and _All
off_), what is open, what is unlocked, and anything urgent (leak, smoke, gas). Only
what the house has, and quiet when all is well. Below it the modes Away, Sleep and
Guest, when the house has them.

**Favourites**: scenes, scripts and any control, pinned with a star. Kept on the
server, so every phone shows the same.

**Rooms**, by floor. A card shows the name, temperature and humidity, whether it is
occupied, one light switch with brightness for the whole room, and what else is
going on (playing, heating, open). The automation line is one of:

| Line      | When                                                               |
| --------- | ------------------------------------------------------------------ |
| Automatic | a Taxis automation for the room is on, and the pause switch is off |
| Paused    | the room's pause switch is on; _Resume_ is next to it              |
| By hand   | the manual override timer is running, with the time left           |
| Your own  | no Taxis automation is on, but others control the room             |
| Manual    | nothing automates it                                               |

**Not in a room**: controls without an area, under the room page's headings. Closed below the
rooms; open, with no summary to press, when there is no room card; 60 of a kind until _Show all_.
A line counts the devices (and entities without one)
Taxis can suggest a room for (or, without room cards, says that rooms make the panel) and
links to **Not in any area**. The panel assigns nothing.

**A room** (`#control/<area>`): lights one by one, climate, covers, media, switches
and fans, locks, scenes and scripts, readings, and its automations, each with a
switch. Only the sections it has. One sentence under the name explains the automation state,
and the page says when what it shows may be old.

What is shown comes from the same inventory as everything else: hidden, disabled,
configuration and diagnostic entities stay out, and so do Taxis's own helpers.
Unavailable things are dimmed and can't be pressed.

Search finds a room or a control by name from the panel.

It is made for a phone first: one column at 390 px, targets of at least 44 px,
usable with a keyboard and a screen reader, and calm motion.

## Not in this version

Cameras, history graphs, per-person panels, access for people who aren't Home
Assistant administrators (the same app edits the configuration), and arranging the
cards by hand.
