# Sensors with a device class the user set count in the history checks

Decided by David, 2026-12-28, when asked whether such sensors should stay out of
the motion checks: "Όχι, να μετράνε" (no, they should count).

The motion and light check, the room walk-through and the drawing-link history used
to leave out any sensor whose device class was set by hand. The rule never took
effect in a real home, because Taxis could not read that setting. Once it could,
setting "motion" on a sensor would have removed it from the checks.

- Eligibility rests on the class in effect (`deviceClass`), whoever set it.
- `deviceClassOverride` is for showing and editing the setting. `undefined` means it
  could not be read, and Taxis then never changes it.
