import assert from "node:assert/strict";
import { config, fixture } from "./config.js";
import { World } from "./world.js";
import { Store } from "./store.js";
import { Orders } from "./requests/index.js";
import { Safety } from "./recovery.js";
export function orders() {
  const f = fixture("orders");
  return f.cases.map((a: any) => {
    const s = new Store(config()),
      w = new World(s, () => 0),
      o = new Orders(w);
    try {
      w.box("M1").physical[0] = w.stack(f.item, 64);
      w.box("W1").physical[0] = w.stack("minecraft:oak_log", 8);
      for (const l of a.occupied ?? [])
        w.box(l).physical[0] = w.stack("minecraft:flint", 1);
      w.survey();
      const owner = o.trust({
        uuid: f.simTrustedUuid,
        enabled: true,
        permissions: {
          channels: f.grant,
          modes: ["FIXED", "DYNAMIC"],
          fixedLabels: ["OUT"],
          actions: ["QUERY", "ORDER", "CANCEL_OWN"],
        },
        expires: null,
      });
      let id = "",
        status = "REJECTED";
      try {
        for (let i = 0; i < (a.repeat ?? 1); i++) {
          if (a.via === "WEB") {
            const r = {
              ...a.request,
              items: a.request.items.map((l: any) => ({
                variantId: o.resolve(l.name).variantId,
                count: l.count,
              })),
            };
            id = o.submit(
              r,
              owner,
              "WEB",
              "web",
              o.preview(r, owner, "WEB").previewId,
            );
          } else if (a.via === "CONSOLE")
            id = o.submit(o.parse(a.request, a.via), "admin", a.via, "console");
          else
            id = o.chat(a.via, a.request, f.simTrustedUuid, a.verified ?? true);
        }
        for (let k = 0; k < 5; k++) o.tick(id);
        status = o.get(id).status;
      } catch (e) {
        if (a.verified !== false) throw e;
      }
      assert.equal(status, a.expect);
      assert.equal(w.box("M1").physical[0]?.count, a.remaining);
      assert.equal(
        s.rows("select * from orders").length,
        a.orders ?? (a.verified === false ? 0 : 1),
      );
      if (a.target) {
        const claim = s.one("select * from output_claims where order_id=?", id);
        assert.equal(claim.state, "AWAITING_EMPTY");
        assert.equal(w.box(claim.container_id).id, a.target);
        const out = w.box(a.target).physical;
        assert.equal(out[0]?.baseId, f.item);
        assert.equal(out[0]?.count, 5);
        assert.equal(out[1]?.count, a.request.items ? 8 : undefined);
        assert.equal(out.slice(2).filter(Boolean).length, 0);
        assert.equal(
          w.box("W1").physical[0]?.count,
          a.request.items ? undefined : 8,
        );
      }
      assert(!w.bag && !w.cursor);
      return [a.id, status];
    } finally {
      s.db.close();
    }
  });
}
export async function recovery() {
  const results = [];
  for (const a of fixture("recovery").cases) {
    let now = 0;
    const s = new Store(config()),
      w = new World(s, () => now);
    const m = w.box("M1"),
      src = w.box("IN"),
      wood = w.box("W1");
    if (a.id !== "route") src.physical[0] = w.stack("minecraft:iron_ingot", 64);
    src.physical[1] = w.stack("minecraft:oak_log", 8);
    w.survey();
    let g = w.safety;
    g.random = () => 0.5;
    g.intent = true;
    const health: string[] = [],
      armedAfterEach: boolean[] = [],
      nextDueMs: number[] = [];
    const count = () => s.rows("select * from transfers").length;
    const route = () => g.record("CONTAINER", m.uid, "ALL", "PATH_BLOCKED");
    const verify = async (reason: string) => {
      const b = g.blocks.find((x) => x.reason_code === reason)!;
      await g.probe(b.id, b.epoch, async () => true, true);
    };
    let otherZoneCompleted = false,
      movesBefore300 = 0,
      replannedQuantity = 0;
    for (const [t, event] of a.events) {
      now = t;
      switch (event) {
        case "routeFailure":
          route();
          break;
        case "finishOtherZoneWork": {
          const move = w.plan();
          assert(move);
          w.execute(move);
          otherZoneCompleted = wood.physical[0]?.count === 8;
          break;
        }
        case "blockRemoved":
        case "confirmAccessPoint":
          await verify("PATH_BLOCKED");
          break;
        case "blockPathAndCapacity":
          g.record("ZONE", "minerals", "ALL", "PATH_BLOCKED");
          g.record("ZONE", "minerals", "DEPOSIT", "NO_CAPACITY");
          g.record("CONTAINER", "O1", "DEPOSIT", "NO_CAPACITY");
          break;
        case "playerTakes32":
          src.physical[0]!.count -= 32;
          w.scan(src);
          break;
        case "verifyPathTwice":
          await verify("PATH_BLOCKED");
          await verify("PATH_BLOCKED");
          break;
        case "verifyCapacityTwice":
          movesBefore300 = count();
          while (g.blocks.length) await verify("NO_CAPACITY");
          break;
        case "withdrawDenied":
          g.record("CONTAINER", m.uid, "WITHDRAW", "PERMISSION_DENIED");
          break;
        case "tick":
          if (g.allows([m.uid], "WITHDRAW")) throw Error("unsafe");
          break;
        case "depositDenied": {
          src.physical[0]!.count = 8;
          w.scan(src);
          assert.throws(() =>
            w.execute(w.plan()!, undefined, (phase) => {
              if (phase === "beforePUT") {
                g.record("CONTAINER", m.uid, "DEPOSIT", "PERMISSION_DENIED");
                g.record("CONTAINER", src.uid, "DEPOSIT", "PERMISSION_DENIED");
              }
            }),
          );
          break;
        }
        case "disconnect":
          g.disconnect();
          break;
        case "reconnect":
          g.connected = true;
          g.recovering = true;
          break;
        case "verifySameBindingAndInventory":
          g.verify(w.c.binding, !w.cursor && !w.bag);
          break;
        case "restart":
          g = new Safety(s, () => now);
          g.armed = false;
          w.safety = g;
          break;
        case "fail":
          nextDueMs.push(
            g.record("CONTAINER", m.uid, "OPEN", "OPEN_TIMEOUT").due_ms,
          );
          break;
        default:
          throw Error(event);
      }
      if (a.id === "replan") {
        const move = w.plan();
        if (move?.i === 0) {
          w.execute(move);
          replannedQuantity = move.n;
        }
      }
      if (health.at(-1) !== g.health) health.push(g.health);
      armedAfterEach.push(g.armed);
    }
    const actual = {
      health: a.id === "route" ? health : g.health,
      otherZoneCompleted,
      manualActions: 0,
      movesBefore300,
      replannedQuantity,
      newWithdrawAttempts: count(),
      policy: g.blocks[0]?.policy,
      held: w.bag?.count,
      repeatedTakes: Math.max(0, count() - 1),
      drops: 8 - (w.bag?.count ?? 0),
      latch: g.latch,
      armedAfterEach,
      nextDueMs,
    };
    for (const [k, v] of Object.entries(a.expected))
      assert.deepEqual(actual[k as keyof typeof actual], v, a.id + " " + k);
    results.push(a.id);
    s.db.close();
  }
  return results;
}
