import { inventoryGuard } from "../../src/adapters/paper-inventory.js";
import { it, expect } from "vitest";
import { config } from "../../src/config.js";
import { classify } from "../../src/items/index.js";
import {
  fields,
  loginSync,
  mapped,
  exact,
  writeVersions,
  type ClickPort,
} from "../../src/adapters/mineflayer.js";
import type { Slots } from "../../src/world.js";
it("waits for login position in either order and flags later corrections", () => {
  for (const first of ["spawn", "forcedMove"] as const) {
    const sync = loginSync();
    expect(sync(first)).toBe("waiting");
    expect(sync(first === "spawn" ? "forcedMove" : "spawn")).toBe("ready");
    expect(sync("forcedMove")).toBe("correction");
  }
  const reconnect = loginSync();
  expect(reconnect("forcedMove")).toBe("waiting");
  expect(reconnect("forcedMove")).toBe("correction");
});
it("A01 A28 old and new item structures", () => {
  expect(writeVersions).toHaveLength(0);
  expect(
    fields({
      metadata: 0,
      nbt: {
        type: "compound",
        value: { CustomModelData: { type: "int", value: 9 } },
      },
    }).customModelData,
  ).toBe(9);
  expect(
    fields({
      metadata: 0,
      components: [{ type: "custom_model_data", data: { floats: [1, 2] } }],
    }).customModelData,
  ).toEqual({ floats: [1, 2] });
  expect(
    fields({ metadata: 0, components: [{ type: "unknown" }] }).unknownComponent,
  ).toBe(true);
});
it.each([27, 54])("A06 A10 A13 exact slot in %i", async (cap) => {
  const slots: Slots = Array(cap + 36).fill(null);
  slots[0] = slots[2] = {
    ...classify("minecraft:iron_ingot", {}, config()),
    count: 64,
    maxStack: 64,
  };
  const win: ReturnType<ClickPort["current"]> = { slots, id: 7, cursor: null };
  let resolve!: (value: typeof win) => void,
    calls = 0,
    acks = 0,
    fail = false;
  const port: ClickPort = {
    current: () => win,
    valid: () => true,
    intent() {},
    confirm() {
      acks++;
    },
    serverObservation: () => new Promise((r) => (resolve = r)),
    async clickWindow(i, b) {
      calls++;
      if (!fail) {
        if (!b) {
          const a = slots[i];
          slots[i] = win.cursor;
          win.cursor = a;
        } else {
          const x = win.cursor!;
          slots[i] = { ...x, count: (slots[i]?.count ?? 0) + 1 };
          win.cursor = { ...x, count: x.count - 1 };
        }
      }
      resolve(structuredClone(win));
    },
  };
  const signal = new AbortController().signal;
  await exact(port, cap, 2, 0, 5, true, signal);
  expect([
    slots[0]?.count,
    slots[2]?.count,
    slots[cap]?.count,
    win.cursor,
    acks,
  ]).toEqual([64, 59, 5, null, 7]);
  expect(mapped(cap, 8, true)).toBe(cap + 35);
  fail = true;
  await expect(exact(port, cap, 1, 0, 5, false, signal)).rejects.toThrow(
    "ACK_UNKNOWN",
  );
  expect(calls).toBe(8);
  win.cursor = slots[0];
  await expect(exact(port, cap, 1, 0, 5, false, signal)).rejects.toThrow();
  expect(calls).toBe(8);
});

it("A79 A81 observation preserves a reserved stack without granting live access", () => {
  const bag: Slots = Array(36).fill(null);
  const stack = {
    ...classify("minecraft:bread", {}, config()),
    count: 30,
    maxStack: 64,
  };
  inventoryGuard(bag, true)(bag);
  bag[35] = stack;
  const verify = inventoryGuard(bag, false);
  verify(structuredClone(bag));
  expect(() => inventoryGuard(bag, true)).toThrow("BAG");
  stack.count--;
  expect(() => verify(bag)).toThrow("CARGO");
  bag[35] = { ...stack, count: 30, variantId: "changed" };
  expect(() => verify(bag)).toThrow("CARGO");
  bag[35] = { ...stack, recognition: "UNKNOWN" };
  expect(() => inventoryGuard(bag, false)).toThrow("BAG");
  bag[35] = null;
  bag[0] = stack;
  expect(() => inventoryGuard(bag, false)).toThrow("BAG");
});
