import type { ButtonControl } from "../../shared/buttons.ts";
import type { RawDevice } from "../model/hierarchy.ts";

const serialPattern = /^[a-f0-9]{16}$/i;
const lanlinkPattern = /^lumi\.([a-fA-F0-9]{16})$/;

// Keep one display control while retaining the registry identity of each input.
export function mergeCompanionControls(devices: readonly RawDevice[], controls: Map<string, ButtonControl>): void {
  const bySerial = new Map<string, { lanlink: string[]; homekit: string[] }>();
  const ambiguous = new Set<string>();
  const add = (serial: string, integration: "lanlink" | "homekit", id: string) => {
    const key = serial.toLowerCase();
    const pair = bySerial.get(key) ?? { lanlink: [], homekit: [] };
    if (!pair[integration].includes(id)) pair[integration].push(id);
    bySerial.set(key, pair);
  };
  for (const device of devices) {
    const identifiers = Array.isArray(device.identifiers) ? device.identifiers.filter((id) => Array.isArray(id) && id.length === 2) : [];
    const lanlink = new Set(
      identifiers.flatMap(([namespace, value]) => {
        const serial = namespace === "aqara_lanlink" && typeof value === "string" ? lanlinkPattern.exec(value)?.[1] : undefined;
        return serial ? [serial.toLowerCase()] : [];
      }),
    );
    for (const serial of lanlink) add(serial, "lanlink", device.id);
    if (lanlink.size > 1) ambiguous.add(device.id);
    if (
      typeof device.serial_number === "string" &&
      serialPattern.test(device.serial_number) &&
      identifiers.some(([namespace, value]) => namespace === "homekit_controller:accessory-id" && typeof value === "string" && value.length > 0)
    )
      add(device.serial_number, "homekit", device.id);
  }
  const pairs: [ButtonControl, ButtonControl][] = [];
  const partners = new Map<string, Set<string>>();
  for (const { lanlink, homekit } of bySerial.values()) {
    if (lanlink.length !== 1 || homekit.length !== 1 || lanlink[0] === homekit[0] || ambiguous.has(lanlink[0])) continue;
    const aqara = controls.get(`device:${lanlink[0]}`);
    const hk = controls.get(`device:${homekit[0]}`);
    if (!aqara || !hk) continue;
    pairs.push([aqara, hk]);
    for (const [id, other] of [
      [aqara.id, hk.id],
      [hk.id, aqara.id],
    ]) {
      const candidates = partners.get(id) ?? new Set<string>();
      candidates.add(other);
      partners.set(id, candidates);
    }
  }
  for (const [aqara, hk] of pairs) {
    if (partners.get(aqara.id)?.size !== 1 || partners.get(hk.id)?.size !== 1 || !controls.has(aqara.id) || !controls.has(hk.id)) continue;
    hk.companionControl = { id: aqara.id, name: aqara.name, areaId: aqara.areaId, integration: "aqara_lanlink" };
    hk.areaId ??= aqara.areaId;
    hk.manufacturer ??= aqara.manufacturer;
    hk.model ??= aqara.model;
    hk.integrations = [...new Set(["homekit_controller", "aqara_lanlink", ...hk.integrations, ...aqara.integrations])];
    hk.gestures.push(...aqara.gestures.map((gesture) => ({ ...gesture, sourceControlId: aqara.id })));
    Object.assign(hk.existing, aqara.existing);
    hk.notes = [...new Set([...hk.notes, ...aqara.notes])];
    if (hk.maintenanceOnly && !aqara.maintenanceOnly) delete hk.maintenanceOnly;
    const matched = new Set(Object.values(hk.existing).flatMap((handlers) => handlers.map(({ id }) => id)));
    const related = new Map([...(hk.related ?? []), ...(aqara.related ?? [])].filter(({ id }) => !matched.has(id)).map((item) => [item.id, item]));
    if (related.size || hk.related || aqara.related) hk.related = [...related.values()];
    controls.delete(aqara.id);
  }
}
