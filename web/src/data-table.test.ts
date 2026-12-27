import { describe, expect, it } from "vitest";

import { dontFit } from "./data-table.tsx";

describe("the note about hidden columns", () => {
  it("agrees with one and with several", () => {
    expect(dontFit(1)).toBe("1 column doesn't fit");
    expect(dontFit(3)).toBe("3 columns don't fit");
  });
});
