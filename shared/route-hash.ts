// Links that used to open the Devices page or the Entities page now open the same
// section of Organize (with its list or its table, whichever the viewer chose),
// and an area's Devices or Entities tab is the one Devices & entities tab.
// Bookmarks keep working: the old hash is turned into the new one, before it is
// read and in the address bar. Anything else is returned as it came.
//
//   #devices, #devices/<id>      #organize/devices, #organize/devices/<id>
//   #entities, #entities/<id>    #organize/entities, #organize/entities/<id>
//   #area/<id>/devices           #area/<id>/devices-entities
//   #area/<id>/entities          #area/<id>/devices-entities
//
// Recipes and Buttons are tabs of one Automations page, and the AI
// administration is a tab of Settings:
//
//   #recipes, #parameters/recipes   #automations/recipes
//   #buttons, #buttons/<control>    #automations/buttons, #automations/buttons/<control>
//   #ai-admin, #ai                  #settings/ai
//
// The automations list in Organize gave way to that page (its older form, for
// names and rooms, is #organize/automations/list):
//
//   #organize/automations           #automations
//
// The control panel is gone, so its links open the Overview or the same room:
//
//   #control, #control/<area>       #guide, #guide/<area>

export const DEVICES_ENTITIES = "devices-entities";

export function normalizeLegacyHash(hash: string): string {
  const parts = hash.replace(/^#/, "").split("/");
  const [head, a, b] = parts;
  if (head === "organize" && a === "automations" && !b && parts.length <= 3) return "#automations";
  if (head === "control" && parts.length <= 2) return a ? `#guide/${a}` : "#guide";
  if (head === "parameters" && a === "recipes") return "#automations/recipes";
  if (head === "recipes" && parts.length === 1) return "#automations/recipes";
  if (head === "buttons" && parts.length <= 2) return a ? `#automations/buttons/${a}` : "#automations/buttons";
  if ((head === "ai-admin" || head === "ai") && parts.length === 1) return "#settings/ai";
  if ((head === "devices" || head === "entities" || head === DEVICES_ENTITIES) && parts.length <= 2) {
    const section = head === "entities" ? "entities" : "devices";
    return a ? `#organize/${section}/${a}` : `#organize/${section}`;
  }
  if (head === "area" && parts.length === 3 && (b === "devices" || b === "entities")) return `#area/${a}/${DEVICES_ENTITIES}`;
  return hash;
}
