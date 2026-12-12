# Floor plan and button sources

## Open a plan

1. Open **Rooms** in the top navigation and select **Floor plan**.
2. Select **Find Home Assistant plans**, choose a plan and select **Load selected plan**. The live reader supports NeonPlan 3D 4.1.2. Use **Check revision** to compare the open drawing with Home Assistant. If the revision changed, select **Reload open plan**. A failed check keeps the last drawing visible and marks it unverified.
3. You can also use **Import NeonPlan JSON** with a standard export up to 5 MB. For a full backup, Taxis opens the main plan. An import has an unverified live revision.

The drawing stays in memory in the current Taxis tab. Choose **Clear plan** to remove it, or reload the tab. Taxis reads live plans on request and does not send plan geometry or import files to an AI service.

## Inspect room links

Select a polygon with a pointer, Enter or Space, or use the **Plan room** list. Taxis matches the explicit Home Assistant area ID and shows each opening, contact and object binding for that room. **Open room** opens the linked room. **Back to floor plan** returns to the room you selected on the drawing.

For example, a plan called _Sample floor_ might link _Guest room_ to its Home Assistant area and place two fixtures on `light.guest_strip`. The two positions share one controllable channel. A shared wall does not establish a route. An open span, a modeled door, and a door with a linked contact provide different evidence. Check missing or duplicate area links and ambiguous geometry before using them to plan behavior.

## Try a night route

Open **Prepare a night route** in the destination room. Choose a linked door contact, an individual strip channel, and destination motion and illuminance sensors. Sensors may be assigned to the Home Assistant area without a verified position on the drawing. **Check existing rules** shows reported links and readable controllers that can reach the strip. Review or reuse a likely existing controller before preparing a duplicate, and review unresolved coverage.

**Run shadow test** compares synthetic cases, including door contact with timely motion, an already-open door, bright light, paused or manual operation, and unknown or stale signals. The example uses a 20-second entry window and a reading below 20 lx. It reports when the candidate would request the strip or would leave the current state alone. The tests use no live sensor readings and create no automation, change or light action.

After checking rule coverage and running a shadow test, open **Optional AI draft** and select **Draft with AI** if you want to compare conservative timing and illuminance alternatives. This uses the configured Strong planning model and requires known pricing and room in the AI budget. The provider receives only the plan source category, rule coverage category, and whether motion and illuminance are linked. The proposed behavior uses your selected entities locally and keeps the existing overlap and safety checks. The fixed shadow test works without an AI provider.

## Read button sources

Under **Buttons**, open a control and choose **Tree** or **Table**. Each verified button and press shows a single summary. Expand a press to inspect its exact Home Assistant sources, handlers or Taxis assignments. A trigger match shows configured behavior. Use the automation's trace for evidence about a specific run.

A linked HomeKit and Aqara LAN pair appears as one control. The numbered HomeKit device triggers are the main rows. **Unverified HomeKit event sources** keeps the event entities separate because an event name such as _Switch Button 4_ does not establish its native trigger number. The event's configured double-press action appears by its source name next to that disclosure. **Additional Aqara LAN sources** shows the LAN inputs and summarizes their known assignments and handlers. Search either source name, and expand **Home Assistant sources** for the original device IDs.
