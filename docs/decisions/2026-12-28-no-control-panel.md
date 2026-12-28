# Taxis has no control panel

Decided by David, 2026-12-28 (translated): "Taxis doesn't have its own dashboard. We
don't care about control. If we want, it can make a dashboard page, but not have one
inside the app. It is an app for managing rooms, entities and automations."

- The Control page is gone, and Taxis can no longer command a device.
- `act()` in `server/ha/socket.ts` reaches only `automation.turn_on` and
  `automation.turn_off`. The control route (used by Describe) and Go live call it, and
  only for a request a person made. AI, Jev, Health and Apply still can't reach it; a
  test pins which files may.

It replaces [Taxis may call services](2026-12-27-control-panel-calls-services.md).
