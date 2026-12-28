# What each room can do

## The owner's request

The user comes in and Taxis tells them what each room can do with the sensors and
devices that are already there, and "add this" if they want more. It checks the
automations, makes new ones, structures everything centrally and makes helpers.
It is not a dashboard and controls no device.

## The four groups (`shared/room-possibilities.ts`)

Each row has an icon, a title, one line of detail and one button.

1. **You have it already.** A Taxis automation is installed (on, off, can't be
   loaded, out of date), or one of the user's own automations controls the same
   lights, thermostats, fan, players or covers. Their own is never called Taxis.
2. **You can have it now.** Every required input is reporting, it is not installed
   and no own automation does it. The line names up to three entities and counts
   the helpers and automations from the real plan. Queued work says so. A night
   light is offered when automatic lighting is there and none is chosen. Room
   occupancy is listed alone only when nothing else brings it.
3. **Check these first.** Equipment that is there but not reporting, disabled or
   without its role; an entity with no room that probably belongs here; or a
   blocker from the plan (a taken entity id, an area code, a conflict).
4. **If you want more.** At most four kinds of device that are truly missing, with
   where to place them and what they give. Never a kind the room already has, never
   a brand, never an appliance power sensor.

A possibility set to "not wanted" appears only in "Turned off for this room".
Unknown is not "no": when the installation or the user's automations could not be
read, the page says so.

## Set up

`planSetup` queues, in order, the helpers the automation uses, Occupancy when it is
needed, then the automation, each planned as if the earlier parts were queued. It
equals what the step by step setup queues press by press
(`server/changes/room-possibilities.test.ts`). The page first shows what will be
made and which of the user's automations act in the room; then one button saves the
room's goal and recipe preference and proposes the whole batch, which is stored all
or nothing. Motion lights keeps the check for existing light controllers.

## What it never does

- It writes nothing to Home Assistant before the user applies.
- It controls no device and builds no dashboard.
- It does not tell the user to buy a kind of device they already have.
