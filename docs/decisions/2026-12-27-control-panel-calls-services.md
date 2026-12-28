# Taxis may call services, but only for a control someone pressed

Replaced on 2026-12-28 by [Taxis has no control panel](2026-12-28-no-control-panel.md).

Decided by David, 2026-12-27: "besides the organizer of entities and automations,
make this the home assistant control panel every user wants".

Before this, Taxis never called a Home Assistant service. A control panel has to.

- `act()` in `server/ha/socket.ts` is the only way to call one. It has its own fixed
  list of services and data, apart from the read and write lists.
- Only the control route and Go live use it, and only for a request a person made by
  pressing something. AI, Jev, Health, the monitor and Apply can't reach it; a test
  pins which files may.
- Unlocking, opening a valve and opening a garage door or gate need a confirmation,
  checked by the server.
- Go live switches automations this way too, instead of saving their configuration
  twice.

Everything else in the rules stands: Taxis never deletes a device or an entity, and
changes to the configuration still go through review and Apply.

Design: [go-live.md](../design/go-live.md).
