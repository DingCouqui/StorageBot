import assert from "node:assert/strict";
import { config, fixture } from "./config.js";
import { World } from "./world.js";
import { Store } from "./store.js";
import { Survival } from "./survival/index.js";
export function survivalCases() {
  const results = [];
  for (const a of [
    ...fixture("survival").cases,
    ...fixture("warehouse-food"),
  ]) {
    const c = config(),
      p = c.s!,
      s = new Store(c),
      w = new World(s, () => 0),
      v = new Survival(w);
    try {
      const food = a.item ?? "minecraft:bread",
        supply = w.box(p.supply.sources[0]),
        ordinary = w.box("M1");
      if (a.enabled !== undefined) p.supply.warehouse.enabled = a.enabled;
      if (a.supply) supply.physical[0] = w.stack(food, a.supply);
      if (a.customBread)
        supply.physical[1] = w.stack(food, a.customBread, {
          displayName: "special",
        });
      if (a.stock) {
        let i = 0;
        for (let n = a.stock - a.reserved; n > 0; n -= 64)
          ordinary.physical[i++] = w.stack(food, Math.min(n, 64));
        if (a.special)
          ordinary.physical[i++] = w.stack(food, a.special, {
            displayName: "special",
          });
        if (a.reserved) ordinary.physical[26] = w.stack(food, a.reserved);
      }
      w.survey();
      if (a.reserved) {
        s.run(
          "insert into orders values('o','demo','WEB','admin',null,null,'r','h','DYNAMIC',null,'QUEUED',1,0,0)",
        );
        s.run(
          "insert into order_lines values('l','o',?,?,0)",
          ordinary.slots[26]!.variantId,
          a.reserved,
        );
        s.run(
          "insert into order_allocations values('a','l',?,26,?,?,null,'HELD')",
          ordinary.uid,
          ordinary.version,
          a.reserved,
        );
      }
      if (a.inside !== undefined) {
        p.death.home.enabled = !!a.enableHome;
        p.death.resumeAfterVerifiedDeath = !!a.autoResume;
        const cargo = (n: number) =>
          n ? w.stack("minecraft:iron_ingot", n) : null;
        w.bag = cargo(a.beforeCargo);
        const result = v.death(
          cargo(a.afterCargo),
          a.inside,
          a.timeout ? undefined : a.landing,
          !!a.autoResume,
        );
        for (const [k, value] of Object.entries(result))
          if (k in a) assert.equal(value, a[k]);
        assert.equal(s.rows("select * from transfers").length, 0);
      } else {
        v.food = a.food ?? 20;
        v.origin = "SUPPLY";
        if (a.reserve) v.reserve = w.stack(food, a.reserve);
        let index = 0;
        v.tick((n) => a.observations?.[index++] ?? n + 5);
        if (a.laterSupply) {
          assert.equal(v.block, "FOOD_UNAVAILABLE");
          supply.physical[0] = w.stack(food, a.laterSupply);
          w.scan(supply);
          v.tick();
        }
        const restock =
          s.one(
            "select sum(actual) n from survival_actions where kind='RESTOCK'",
          ).n ?? 0;
        for (const [k, value] of Object.entries({
          eat: v.status.consumed,
          restock,
          afterFood: v.food,
          afterReserve: v.reserve?.count ?? 0,
          block: v.block,
        }))
          if (k in a) assert.equal(value, a[k], a.id + " " + k);
        if (a.stock) {
          const left = ordinary.physical.reduce(
            (n, x) => n + (x?.count ?? 0),
            0,
          );
          assert.equal(a.stock + a.special - left, a.expectedFromWarehouse);
          assert.equal(ordinary.physical[26]?.count ?? 0, a.reserved);
          if (a.supply) assert.equal(restock, 32);
        }
      }
      results.push(a.id ?? [food, a.expectedFromWarehouse]);
    } finally {
      s.db.close();
    }
  }
  return results;
}
