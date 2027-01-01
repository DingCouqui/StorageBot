import assert from "node:assert/strict";
import { config, fixture, read } from "./config.js";
import { registry, classify } from "./items/index.js";
import { Store } from "./store.js";
import { World } from "./world.js";
export function scenario(custom = false) {
  const c = config(),
    f = fixture(custom ? "custom-paper" : "scenario");
  if (custom) {
    c.policy.moveSpecialItems = f.overrides.moveSpecialItems;
    for (const a of c.warehouse.containers)
      a.category = f.overrides.bind[a.id] ?? a.category;
  }
  let now = 0;
  const s = new Store(c),
    w = new World(s, () => now),
    aliases = new Map<string, string>();
  try {
    if (custom) w.items = registry(read(f.rules).items, c);
    for (const [l, values] of Object.entries(f.initial))
      for (const [i, name, n] of values as [number, string, number][]) {
        const x = w.stack(f.baseId ?? name, n, f.variants?.[name], 64, l + i);
        w.box(l).physical[i] = x;
        aliases.set(x.variantId, name);
      }
    w.survey();
    for (const e of f.events ?? []) {
      now = e.atMs;
      const a = w.box(e.container);
      if (e.type === "replace") a.physical[e.slot] = w.stack(e.item, e.count);
      else w.event(a, e.type === "open");
      if (e.type === "close") {
        assert(!w.scan(a));
        now += c.timing.lidDebounceMs;
        assert(w.scan(a));
        assert(!w.fresh(a));
      }
    }
    now = f.startPlanningAtMs ?? 0;
    w.survey();
    const moves = w.drain(),
      remaining = w.drain();
    assert.equal(moves, f.expectedMovements ?? 5);
    assert.equal(remaining, f.expectedRemainingMoves ?? 0);
    const slots = Object.fromEntries(
      w.boxes.map((a) => [
        a.id,
        a.physical.flatMap((x, i) =>
          x ? [[i, aliases.get(x.variantId), x.count]] : [],
        ),
      ]),
    );
    for (const l of Object.keys(slots))
      assert.deepEqual(slots[l], f.expected[l] ?? []);
    const totals: Record<string, number> = {},
      available: Record<string, number> = {};
    for (const x of w.inventory()) {
      const k =
        x.logicalId ?? (x.recognition === "VANILLA" ? x.baseId : "unresolved");
      totals[k] = (totals[k] ?? 0) + x.observed;
      if (x.available) available[k] = (available[k] ?? 0) + x.available;
    }
    assert.deepEqual(totals, f.expectedTotals ?? f.expectedObserved);
    if (!custom) assert.deepEqual(available, f.expectedAvailable);
    const inTransit = s.one("select sum(taken-deposited) n from transfers").n;
    assert.equal(inTransit, f.expectedInTransit ?? 0);
    assert(!w.bag && !w.cursor);
    return { moves, remaining, slots, totals, available, inTransit };
  } finally {
    s.db.close();
  }
}
export function materials() {
  const f = fixture("custom-materials"),
    c = config();
  c.warehouse.rules.push(...f.addCategories);
  c.policy.moveSpecialItems = f.moveSpecialItems;
  for (const a of f.cases) {
    const r = classify(a.baseId, a.fields, c, registry(f.items, c));
    assert.equal(r.recognition, a.recognition);
    assert.equal(r.effectivePolicy, a.effectivePolicy);
  }
  return f.cases.length;
}
const action = process.argv[2];
if (action === "scenario") console.log(JSON.stringify(scenario()));
if (action === "custom")
  console.log(
    JSON.stringify({ paper: scenario(true), materials: materials() }),
  );
import { orders, recovery } from "./cases.js";
if (action === "orders") console.log(JSON.stringify(orders()));
if (action === "recovery") console.log(JSON.stringify(await recovery()));
import { survivalCases } from "./foodCases.js";
if (action === "survival") console.log(JSON.stringify(survivalCases()));
