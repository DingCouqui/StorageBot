import { it, expect } from "vitest";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { Navigation } from "../../src/adapters/navigation.js";
import { config, fixture, read, survival } from "../../src/config.js";
import {
  canonical,
  capacity,
  classify,
  registry,
} from "../../src/items/index.js";
import { path, halves, type Half } from "../../src/space.js";
import { words, norm } from "../../src/requests/index.js";
const c = config(),
  w = c.warehouse;
it("accepts ray hits across vec3 copies but rejects obstructed targets", () => {
  const hit = { position: { x: 2, y: 64, z: 2 } };
  const bot = {
    entity: { position: new Vec3(...w.home) },
    entities: {},
    world: { raycast: () => hit },
  } as unknown as Bot;
  const nav = new Navigation(
    bot,
    w,
    () => true,
    () => {},
  );
  const target = new Vec3(2.5, 64.5, 2.5);
  expect(nav.route(target)).toEqual([w.home]);
  hit.position.z = 3;
  expect(nav.route(target)).toEqual([]);
});
it("A01 A93 rejects incomplete profiles and unsafe defaults", () => {
  expect(() => config({ STORAGEBOT_MODE: "live" })).toThrow("MC_HOST");
  expect(() => config({ STORAGEBOT_ALLOW_WRITE: "yes" })).toThrow();
  expect(survival.safeParse({ ...c.s, keepInventory: true }).success).toBe(
    false,
  );
  expect(
    survival.safeParse({ ...c.s, supply: { ...c.s!.supply, reserveBelow: 33 } })
      .success,
  ).toBe(false);
});
it("A02 mutual pair for every facing and half", () => {
  const dirs = ["north", "east", "south", "west"];
  for (const [i, facing] of dirs.entries()) {
    const a: Half = { kind: "chest", at: [7, 64, 4], facing, type: "left" },
      b: Half = {
        ...a,
        type: "right",
        at: [7 + [1, 0, -1, 0][i], 64, 4 + [0, 1, 0, -1][i]],
      };
    expect(halves(w, a, () => b)).toHaveLength(2);
    expect(halves(w, a, () => b)).toEqual(halves(w, b, () => a));
    expect(halves(w, a, () => undefined)).toEqual([]);
    expect(halves(w, { ...a, type: "single" }, () => undefined)).toHaveLength(
      1,
    );
    expect(halves(w, { ...a, kind: "barrel" }, () => undefined)).toHaveLength(
      1,
    );
  }
  expect(
    halves(
      w,
      { kind: "chest", at: [14, 64, 4], facing: "north", type: "left" },
      () => {
        throw Error();
      },
    ),
  ).toEqual([]);
});
it("A04 A39 A40 bounded detour, blocked and aborted", () => {
  const goal = (p: number[]) => p[0] === 6 && p[2] === 4;
  expect(path(w, w.home, goal, (p) => p[0] !== 4 || p[2] !== 4)).toHaveLength(
    7,
  );
  expect(path(w, w.home, goal, (p) => p[0] !== 4)).toEqual([]);
  expect(
    path(
      w,
      w.home,
      (p) => p[2] === 1,
      () => true,
    ),
  ).toEqual([]);
  expect(() =>
    path(w, w.home, goal, () => true, AbortSignal.abort()),
  ).toThrow();
});
it("A05 A06 A29 A30 A31 A32 exact policies and typed identity", () => {
  expect(canonical({ a: 1, b: 2 })).toBe(canonical({ b: 2, a: 1 }));
  expect(
    new Set(
      [1n, 1, "1", null, [], {}, undefined, Buffer.from([1]), [1]].map(
        canonical,
      ),
    ).size,
  ).toBe(9);
  const a = config();
  a.policy.moveSpecialItems = true;
  const r = registry(read("config/custom-items.demo.json").items, a),
    paper = fixture("custom-paper");
  const item = (f: any) => classify(paper.baseId, f, a, r);
  expect(item(paper.variants.fake).movable).toBe(false);
  expect(item(paper.variants.noteA).variantId).not.toBe(
    item(paper.variants.noteB).variantId,
  );
  const x = { ...item(paper.variants.ticket), count: 8, maxStack: 64 };
  expect(capacity(x, x)).toBe(0);
  expect(capacity(x, null)).toBe(64);
  r.push({ ...r[0], id: "custom:other" });
  expect(item(paper.variants.ticket).recognition).toBe("CONFLICT");
  a.policy.protectedBaseIds.push(paper.baseId);
  expect(item({}).movable).toBe(false);
  for (const maxStack of [1, 16, 64]) {
    const v = {
      ...classify("minecraft:stone", {}, c),
      count: maxStack,
      maxStack,
    };
    expect(capacity(v, v)).toBe(0);
    expect(capacity(v, null)).toBe(maxStack);
  }
  expect(classify("minecraft:shulker_box", {}, c).movable).toBe(false);
});
it("A20 competing equal priorities are immovable", () => {
  const a = config();
  a.warehouse.rules.push({ ...a.warehouse.rules[0], id: "second" });
  expect(classify("minecraft:iron_ingot", {}, a).movable).toBe(false);
});
function keys(a: any): any {
  return typeof a === "string"
    ? a.trim()
      ? (a.match(/\{[^}]+\}/g)?.sort() ?? [])
      : null
    : Object.fromEntries(Object.entries(a).map(([k, v]) => [k, keys(v)]));
}
it("A22 A24 dictionaries and placeholders", () => {
  expect(keys(words[0])).toEqual(keys(words[1]));
  expect(JSON.stringify(keys(words[0]))).not.toContain("null");
  expect(keys({ ...words[0], nav: {} })).not.toEqual(keys(words[1]));
  expect(keys("{qty}")).not.toEqual(keys("{count}"));
  expect(norm("Iron Ingot")).toEqual(norm("iron_ingot"));
});
