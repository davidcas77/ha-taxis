# Floor plan and button sources

## Open a plan

1. Open **Rooms** in the top navigation and select **Floor plan**.
2. Select **Find Home Assistant plans**, choose a plan and select **Load selected plan**. The live reader supports NeonPlan 3D 4.1.2 and later 4.x releases. Use **Check revision** to compare the open drawing with Home Assistant. If the revision changed, select **Reload open plan**. A failed check keeps the last drawing visible and marks it unverified.
3. You can also use **Import NeonPlan JSON** with a standard export up to 5 MB. For a full backup, Taxis opens the main plan. If you want to retain Home Assistant entity links, use a private export with entities and keep the file local. An import has an unverified live revision.

The drawing stays in memory in the current Taxis tab. Choose **Clear plan** to remove it, or reload the tab. Taxis reads live plans on request and does not send plan geometry or import files to an AI service.

## Inspect room links

Select a polygon with a pointer, Enter or Space, or use the **Plan room** list. Taxis matches the explicit Home Assistant area ID and shows each opening, contact and object binding for that room. **Open room** opens the linked room. **Back to floor plan** returns to the room you selected on the drawing.

For example, a plan called _Sample floor_ might link _Guest room_ to its Home Assistant area and place two fixtures on `light.guest_strip`. The two positions share one controllable channel. A shared wall does not establish a route. An open span, a modeled door, and a door with a linked contact provide different evidence. Check missing or duplicate area links and ambiguous geometry before using them to plan behavior.

## Check links across the drawing

Open **Check plan links** to review linked channels across the drawing. Select **Check past 7 days** to read up to 64 distinct channels at once. For a larger plan, use **Recorder batch**. Room and channel filters only affect the list. Use **Download link report** before switching batches to keep the current results. Repeated placements of the same entity share one result.

The check reads individual lights and switches, motion and presence detectors, and binary contacts and tilt sensors with a verified Home Assistant role. It skips helpers, groups, camera channels, disabled or hidden entries, diagnostics and unverified roles. A switch is shown as a switch. Review links to a different or unassigned Home Assistant area.

The summary shows confirmed changes, channels that stayed steady where Recorder had data, gaps and channels that could not be read. An unavailable channel today can still have useful earlier history. Use **Check devices** on a room to confirm physical placement and what each circuit controls.

The window ends five seconds before the read so Recorder can catch up. Taxis sends only entity IDs for the batch to its local server. It verifies those channels and reads at most eight at a time. Each check can use up to eight Recorder requests, including any smaller reads used to recover a capped response. Channels beyond these limits appear as unreadable. Drawing contents stay in the tab. The check makes no changes and uses no AI service. The motion-observation Demo House projects synthetic Kitchen activity into the requested week.

## Check a room walk-through

Choose a plan room with a unique Home Assistant area link. Open **Check room devices** and select up to eight individual channels, such as a motion detector, window contact, illuminance sensor or light. The drawing shows which links have a placement and which channels are only assigned to the area. Operate the device or walk through the room, give Recorder a few seconds to catch up, then select **Read last 10 minutes**.

The check reads a ten-minute Recorder window that ends five seconds before the request. It shows the last few confirmed changes, including recorded lx values, and flags unavailable periods and channels without reliable history. Recorder supports checking when a state changed. Contact polarity, physical placement and who or what caused a change still need local verification. Taxis sends only the selected area and channel IDs to its local server and makes no Home Assistant changes or AI requests.

Demo House with motion observation enabled uses synthetic Kitchen events positioned within the requested ten-minute window.

## Plan a room automation

Select a room and open **Plan room automation**. Choose room occupancy, automatic lighting, or door and window reminders where relevant. The planner gives a reason and a first check from the drawing and current Home Assistant evidence. **Plan and equipment evidence** shows drawn and unlinked fixtures, unique channels, and sensors with a known placement or only an area assignment. Compare named controllers under the mapped-light rules when a rule already exists.

Select **Open Equipment** to review that outcome in the linked room. The room's existing setup takes you through equipment, parameters and a separate review before you can queue an installation. If the area link is unverified, the drawing needs a revision check, or the inventory is stale, resolve that step first. An imported drawing uses its saved geometry and the current Home Assistant read. Its live revision remains unverified.

**Optional Jev review** is available for outcomes the local planner can support. **Ask Jev to compare** sends the eligible outcome choices and bounded counts and categories about equipment, openings and rule coverage. Room names, entity IDs and geometry stay in Taxis. Jev suggests an eligible outcome or a check to run first. Taxis shows when it was checked and whether the result was cached, and discards results when the room or evidence changes. The local plan is available without a key.

## Try a night route

Open **Prepare a night route** in the destination room. Choose a linked door contact, an individual strip, motion, illuminance, a main light or its switch, and an existing pause helper. Sensors may be assigned to the Home Assistant area without a verified position on the drawing.

**Check existing rules** reads the selected links and checks the strip for existing controllers, including the room’s Taxis lighting recipe and disabled controllers. Open a controller from the comparison, inspect its triggers, conditions and actions, and reuse it if it already serves the route. Download the review notes when coverage is incomplete or a controller may overlap.

**Run shadow test** evaluates synthetic cases and explains each skipped action. The default waits up to 20 seconds for motion after the door opens, with the sun below the horizon and illuminance under 20 lx. You can adjust both thresholds locally. The already-open option also lets later motion qualify while the door stays open and the contact has reported within five minutes. The lux reading must be in lx and reported within five minutes. The strip stays as it is when the selected main light or pause helper is on, the strip is already on, or a required signal is unavailable.

**Check recorded entries** compares the two door policies over the last 24 hours or past week using the selected links, door polarity, thresholds and `sun.sun`. Options marked **Recorder only** have a verified link and an unusable current state. Pick them for history and wait for usable readings before live review. An already-open match requires a stored contact update in the five minutes before motion, and the brightness check uses a stored lx update in that same period. Expand **Signal coverage and examples** for gaps and sample times. The strip summary describes its recorded state within five seconds of motion. Verify last-reported freshness and direction of travel separately, and check controller traces to explain any strip actions. The comparison stays local and leaves Home Assistant unchanged.

**Optional AI draft** uses the configured Strong planning model when pricing and budget are available. The provider receives the plan source category, rule coverage category and whether motion and illuminance are linked. You can adopt its bounded timing and illuminance suggestions and review the updated shadow results locally.

**Night route handover** gives you the selected entities, checks and synthetic results as local review notes. YAML is available for a current connected drawing, fresh rule coverage and verified entity links. Confirm the selected pause and main light and review physical, indirect and external controls before copying or downloading the YAML. Give the draft to the Home Assistant owner to check configuration and confirm it is disabled when first loaded. The draft targets one strip and uses that light’s existing turn-on defaults for brightness and color. [Home Assistant YAML automation configuration](https://www.home-assistant.io/docs/automation/yaml/)

## Read button sources

Under **Buttons**, open a control and choose **Tree** or **Table**. Each verified button and press shows a single summary. Expand a press to inspect its exact Home Assistant sources, handlers or Taxis assignments. A trigger match shows configured behavior. Use the automation's trace for evidence about a specific run.

A linked HomeKit and Aqara LAN pair appears as one control. The numbered HomeKit device triggers are the main rows. **Unverified HomeKit event sources** keeps the event entities separate because an event name such as _Switch Button 4_ does not establish its native trigger number. The event's configured double-press action appears by its source name next to that disclosure. **Additional Aqara LAN sources** shows the LAN inputs and summarizes their known assignments and handlers. Search either source name, and expand **Home Assistant sources** for the original device IDs.
