import { describe, expect, it } from "vitest";

import { helperKind } from "./helper-kind.ts";
import { organizeEntityType } from "./organize.ts";
import { HELPER_DOMAINS, HELPER_PLATFORMS } from "./roles.ts";

const helper = (domain: string, platform: string, members: string[] = [], deviceClass: string | null = null) => ({ domain, platform, members, deviceClass });

describe("what a helper is", () => {
  it("has its own words for every domain and platform listed as a helper", () => {
    const every = [...[...HELPER_DOMAINS].map((domain) => helper(domain, domain)), ...[...HELPER_PLATFORMS].map((platform) => helper("sensor", platform))];
    for (const item of every) {
      expect(organizeEntityType({ ...item, categoryScope: "helpers" })).toBe("helpers");
      expect(helperKind(item).label, `${item.platform}/${item.domain}`).not.toBe("Helper");
    }
  });

  it("names a group by what it holds, and says what a light or switch group does", () => {
    const lights = helper("light", "group", ["light.a", "light.b"]);
    expect(helperKind(lights)).toEqual({
      label: "Light group · 2 lights",
      members: { one: "light", many: "lights" },
      means: "Turning it on or off does the same to both lights.",
    });
    expect(helperKind(helper("light", "group", ["light.a", "light.b", "light.c"])).means).toBe("Turning it on or off does the same to all 3 lights.");
    expect(helperKind(helper("switch", "group", ["switch.a"])).means).toBe("Turning it on or off does the same to its switch.");
    expect(helperKind(helper("binary_sensor", "group", ["binary_sensor.a", "binary_sensor.b", "binary_sensor.c"], "motion"))).toMatchObject({
      label: "Motion group · 3 sensors",
      means: null,
    });
    // An unavailable group reports no members, and is still told by its platform.
    expect(helperKind(helper("light", "group")).label).toBe("Light group");
  });

  it("counts only the members that exist, and says how many are missing", () => {
    const lights = helper("light", "group", ["light.a", "light.b", "light.gone"]);
    expect(helperKind(lights, (id) => id !== "light.gone").means).toBe("Turning it on or off does the same to both lights. 1 listed light is missing.");
    expect(helperKind(lights, () => false).means).toBe("3 listed lights are missing.");
  });

  it("falls back honestly", () => {
    expect(helperKind(helper("input_boolean", "input_boolean")).label).toBe("Toggle");
    expect(helperKind(helper("sensor", "template")).label).toBe("Template sensor");
    expect(helperKind(helper("light", "hue", ["light.a", "light.b"])).label).toBe("Light group · 2 lights");
    expect(helperKind(helper("sensor", "something_new")).label).toBe("Helper");
  });
});
