import { expect, it } from "vitest";
import { buildMockRegistry } from "../../scripts/mock-ha-core.ts";
import type { Change } from "../../shared/types.ts";
import { fakeHa } from "../references/fake-ha.ts";
import { applyHelperChanges } from "./helpers.ts";

const replacement: Change = {
  id: 1,
  kind: "helper",
  op: "update",
  targetId: "light.garage_all",
  before: { entities: ["light.garage_ceiling"] },
  after: { entities: ["light.garage_bench"] },
  scope: null,
  createdAt: "",
};

it.each(["state disappeared", "member list disappeared", "member list malformed"])(
  "refuses an unverified group membership after review when its %s",
  async (failure) => {
    const fake = fakeHa(buildMockRegistry());
    const index = fake.home.states.findIndex(({ entity_id }) => entity_id === replacement.targetId);
    const group = fake.home.states[index];
    if (failure === "state disappeared") fake.home.states.splice(index, 1);
    if (failure === "member list disappeared") group.attributes = {};
    if (failure === "member list malformed") group.attributes = { entity_id: ["light.garage_ceiling", 1] };

    const outcomes = await applyHelperChanges([replacement], {
      ha: fake.ha,
      rest: fake.api,
      readFresh: fake.readFresh,
      realIds: new Map(),
      renamed: new Map(),
    });
    expect(outcomes).toMatchObject([{ ok: false, message: expect.stringContaining("could not be verified") }]);
    expect(fake.rest).toEqual([]);
    expect(fake.writes().ws).toEqual([]);
  },
);
