import { describe, expect, it } from "vitest";
import { id } from "./contract";
import { newId } from "./ids";

describe("newId", () => {
  it("makes prefixed ids the contract accepts, all different", () => {
    const ids = Array.from({ length: 200 }, () => newId("wk"));
    for (const made of ids) {
      expect(made).toMatch(/^wk_[a-z0-9]{10}$/);
      expect(id.safeParse(made).success).toBe(true);
    }
    expect(new Set(ids).size).toBe(ids.length);
    expect(newId("in")).toMatch(/^in_/);
  });
});
