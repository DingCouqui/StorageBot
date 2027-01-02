import { it, expect, afterEach } from "vitest";
import { config } from "../../src/config.js";
import { Store } from "../../src/store.js";
import { World } from "../../src/world.js";
import { Orders } from "../../src/requests/index.js";
import { Survival } from "../../src/survival/index.js";
import { randomUUID } from "node:crypto";
import { mkdirSync, unlinkSync } from "node:fs";
const stores: Store[] = [],
  files: string[] = [];
function setup(file = ":memory:") {
  const db = new Store(config(), file),
    clock = { t: 0 },
    w = new World(db, () => clock.t);
  stores.push(db);
  return {
    db,
    clock,
    w,
    o: new Orders(w),
    a: w.box("IN"),
    m: w.box("M1"),
    g: w.safety,
    life: new Survival(w),
  };
}
it("leaves compatible stock in an unbound storage box without assigning it", () => {
  const { w } = setup();
  const b = w.box("M2");
  b.physical[0] = w.stack("minecraft:iron_ingot", 7);
  w.survey();
  expect(w.plan()).toBeUndefined();
  expect(b.category).toBeUndefined();
  b.physical[1] = w.stack("minecraft:oak_log", 3);
  w.survey();
  expect(w.plan()).toMatchObject({ i: 1, n: 3 });
});
afterEach(() => {
  for (const s of stores.splice(0)) if (s.db.open) s.db.close();
  for (const f of files.splice(0)) unlinkSync(f);
});
function file() {
  mkdirSync("data", { recursive: true });
  const f = "data/" + randomUUID() + ".sqlite";
  files.push(f);
  return f;
}
const iron = "minecraft:iron_ingot";
it("A03 A08 A09 A14 dirty race, partial scan and stale stock", () => {
  const { w, m, db, clock } = setup();
  m.physical[0] = w.stack(iron, 10);
  w.survey();
  w.event(m, true);
  const seq = m.dirty;
  w.event(m, false);
  clock.t = 4000;
  m.physical[0] = null;
  expect(w.scan(m, seq)).toBe(false);
  expect(w.inventory()[0].uncertain).toBe(10);
  w.survey(AbortSignal.abort());
  expect(
    db.one("select state from scan_sessions order by rowid desc").state,
  ).toBe("CANCELLED");
  expect(w.scan(m)).toBe(true);
  expect(w.fresh(m)).toBe(false);
  clock.t = 30000;
  expect(w.fresh(m)).toBe(true);
  m.physical[0] = w.stack(iron, 12);
  w.survey();
  clock.t += 1200001;
  expect(w.inventory()[0].available).toBe(0);
  expect(w.inventory()[0].observed).toBe(12);
});
it("A07 A11 full destination, no take, source replacement", () => {
  const { w, m, a } = setup();
  a.physical[0] = w.stack(iron, 10);
  for (const b of [m, w.box("M2"), w.box("O1")])
    b.physical.fill(w.stack(iron, 64));
  w.survey();
  expect(w.plan()).toBeUndefined();
  m.physical[3] = null;
  w.scan(m);
  const move = w.plan()!;
  move.a.physical[move.i] = w.stack("minecraft:stone", 5);
  expect(() => w.execute(move)).toThrow();
  expect(w.bag).toBeNull();
});
it.each(["beforeTAKE", "afterTAKE", "beforePUT", "afterPUT"])(
  "A12 A13 A15 A43 A55 no replay after %s",
  (phase) => {
    const f = file(),
      { w, db, a } = setup(f);
    a.physical[0] = w.stack(iron, 5);
    w.survey();

    expect(() =>
      w.execute(w.plan()!, undefined, (p) => {
        if (p === phase) throw Error("crash");
      }),
    ).toThrow();
    db.db.close();
    const next = setup(f);
    expect(next.g.latch).toBe("REVIEW");
    expect(next.g.armed).toBe(false);
    expect(next.db.one("select count(*) n from transfers").n).toBe(1);
    expect(next.db.rows("select * from reservations")).toHaveLength(2);
  },
);
it("A18 deterministic conservation 100 sets", () => {
  let seed = 42;
  const rand = () => {
    seed = (Math.imul(1664525, seed) + 1013904223) >>> 0;
    return seed;
  };
  const { w, a } = setup();
  for (let i = 0; i < 100; i++) {
    for (const b of w.boxes) b.physical.fill(null);
    for (let j = 0; j < 5; j++)
      a.physical[j] = w.stack(
        [iron, "minecraft:oak_log", "minecraft:flint"][rand() % 3],
        (rand() % 64) + 1,
      );
    w.survey();
    const tally = () => w.inventory().map((x) => [x.variantId, x.observed]);
    const start = tally();
    w.drain();
    expect(tally()).toEqual(start);
    expect(w.drain()).toBe(0);
    for (const x of w.boxes.flatMap((b) => b.physical))
      if (x) expect(x.count).toBeLessThanOrEqual(x.maxStack);
  }
}, 30000);
it("A35 reopen independently verified backup", () => {
  const { db, m, w } = setup(file());
  m.physical[0] = w.stack(iron, 56);
  w.survey();
  const dest = file();
  db.backup(dest);
  const restored = setup(dest);
  expect(restored.db.db.pragma("user_version", { simple: true })).toBe(5);
  expect(restored.db.db.pragma("foreign_key_check")).toEqual([]);
  expect(restored.w.inventory()[0].observed).toBe(56);
  expect(restored.w.inventory()[0].available).toBe(0);
});
it("A36 A37 A38 A44 A45 A48 least scope", () => {
  const { g, m, w } = setup();
  m.physical[0] = w.stack(iron, 5);
  w.survey();
  g.record("CONTAINER", m.uid, "WITHDRAW", "PERMISSION_DENIED");
  expect(w.scan(m)).toBe(true);
  expect(w.inventory()[0].available).toBe(0);
  expect(g.allows([m.uid], "DEPOSIT")).toBe(true);
  g.record("ITEM_CONTAINER", "variant:box", "DEPOSIT", "ITEM_DENIED");
  g.record("SLOT", "box:2", "WITHDRAW", "ITEM_DENIED");
  expect(g.allows(["variant:other", "box:1"], "WITHDRAW")).toBe(true);
  expect(g.allows(["variant:box"], "DEPOSIT")).toBe(false);
  g.record("CONTAINER", m.uid, "OPEN", "GUI");
  expect(w.scan(m)).toBe(false);
  expect(w.scan(w.box("W1"))).toBe(true);
  expect(g.blocks.every((b) => b.due_ms === null)).toBe(true);
});
it("A46 A50 A51 A53 A54 stale probe, backoff and revocation", async () => {
  const { clock, g } = setup();
  g.random = () => 0.5;
  const b = g.record("CONTAINER", "M1", "OPEN", "SLOW_SERVER", 50000);
  await expect(
    g.probe(b.id, b.epoch, async () => true, true),
  ).rejects.toThrow();
  clock.t = 50000;
  await g.probe(b.id, b.epoch, async () => {
    g.disconnect();
    return true;
  });
  expect(g.blocks[0].breaker).toBe("OPEN");
  g.stop("STOP");
  g.connected = true;
  g.verify("simulation", true);
  expect(g.armed).toBe(false);
  for (let i = 0; i < 20; i++)
    g.record("CONTAINER", "M1", "OPEN", "SLOW_SERVER");
  expect(g.blocks).toHaveLength(1);
  expect(g.blocks[0].due_ms).toBe(350000);
});
it("A59 A63 A65 A68 A69 A71 A73 held stock and claims", () => {
  const { o, w, m, clock } = setup();
  m.physical[0] = w.stack(iron, 64);
  w.survey();
  const r = o.parse("order create iron_ingot 64 dynamic", "CONSOLE");
  const id = o.submit(r, "admin", "CONSOLE", "a");
  expect(w.inventory()[0].available).toBe(0);
  expect(o.submit(r, "admin", "CONSOLE", "a")).toBe(id);
  expect(() => o.submit(r, "admin", "CONSOLE", "b")).toThrow();
  o.tick(id);
  o.tick(id);
  expect(o.get(id).status).toBe("DELIVERED");
  const b = w.box("OUT2");
  b.physical.fill(null);
  w.scan(b);
  o.release();
  expect(o.db.one("select state from output_claims").state).toBe(
    "AWAITING_EMPTY",
  );
  clock.t++;
  w.scan(b);
  o.release();
  expect(o.db.one("select state from output_claims").state).toBe("RELEASED");
  m.physical[0] = w.stack(iron, 64);
  w.scan(m);
  const second = o.submit(r, "admin", "CONSOLE", "b");
  b.physical[2] = w.stack(iron, 1);
  o.tick(second);
  expect(o.get(second).status).toBe("REVIEW");
  expect(m.physical[0]?.count).toBe(64);
});
it("A64 A74 invalid quantities and targets", () => {
  const { o, w, m } = setup();
  m.physical[0] = w.stack(iron, 64);
  w.survey();
  for (const n of ["0", "1.2", "-1", "9999999999999999999", "2 1 2 3", "2;get"])
    expect(() => o.parse("get 铁锭 " + n, "WHISPER")).toThrow();
  expect(() =>
    o.submit(
      o.parse("order create 铁锭 1 fixed M1", "CONSOLE"),
      "admin",
      "CONSOLE",
      "a",
    ),
  ).toThrow();
});
it("A79 A81 A82 A83 A91 A100 safety gates", () => {
  const { life, w, m, g } = setup();
  life.food = 19;
  life.origin = "SUPPLY";
  life.reserve = w.stack("minecraft:bread", 10);
  w.cursor = life.reserve;
  life.tick();
  expect(life.food).toBe(19);
  w.cursor = null;
  life.hp = 6;
  expect(life.ready).toBe(false);
  life.hp = 20;
  life.tick((n) => n);
  expect(g.latch).toBe("REVIEW");
  life.tick();
  expect(life.status.consumed).toBe(0);
  const q = setup();
  q.w.c.s!.supply.warehouse.enabled = true;
  m.physical.fill(null);
  q.m.physical[0] = q.w.stack("minecraft:bread", 64);
  q.m.physical[1] = q.w.stack("minecraft:bread", 64);
  q.w.survey();
  q.life.restock(() => {
    q.m.physical[1] = null;
  });
  expect(q.life.reserve).toBeNull();
});
it.each(["alternate", "return", "neither"])("A42 A43 verified %s", (kind) => {
  const { a, m, w, g, db } = setup(),
    other = w.box("M2");
  a.physical[0] = w.stack(iron, 8);
  w.survey();
  if (kind === "alternate") other.category = "iron";
  const run = () =>
    w.execute(w.plan()!, undefined, (p) => {
      if (p === "beforePUT") {
        g.record("CONTAINER", m.uid, "DEPOSIT", "PERMISSION_DENIED");
        if (kind === "neither")
          g.record("CONTAINER", a.uid, "DEPOSIT", "PERMISSION_DENIED");
      }
    });
  if (kind === "neither") {
    expect(run).toThrow();
    expect(w.bag?.count).toBe(8);
    expect(g.latch).toBe("REVIEW");
  } else {
    run();
    expect(w.bag).toBeNull();
    expect(w.inventory()[0].inTransit).toBe(0);
    expect((kind === "return" ? a : other).physical[0]?.count).toBe(8);
    expect(db.one("select status from tasks").status).toBe(
      kind === "return" ? "FAILED" : "DONE",
    );
  }
  expect(
    db.rows("select * from transfer_steps where action='TAKE'"),
  ).toHaveLength(1);
});
it.each(["afterTAKE", "afterPUT"])(
  "A41 independent physical evidence %s",
  (phase) => {
    const { a, w, db } = setup();
    a.physical[0] = w.stack(iron, 7);
    w.survey();
    expect(() =>
      w.execute(w.plan()!, undefined, (p) => {
        if (phase === p) throw Error();
      }),
    ).toThrow();
    const id = db.one("select id from tasks").id;
    expect(w.reconcile(id)).toBe(
      phase === "afterTAKE" ? "PUT_ONLY" : "COMPLETED",
    );
    expect(db.rows("select * from transfer_steps")).toHaveLength(
      phase === "afterTAKE" ? 1 : 2,
    );
  },
);
it("A52 local grant requires both copies, restart verifies before arming", () => {
  const name = file(),
    c = config();
  c.r.authorization = "PERSISTENT";
  const first = new Store(c, name),
    world = new World(first);
  world.safety.arm();
  first.db.close();
  const second = new Store(c, name),
    next = new World(second);
  next.safety.restore(false);
  expect(next.safety.armed).toBe(false);
  next.safety.restore(true);
  expect(next.safety.armed).toBe(true);
  next.safety.stop("STOP");
  second.db.close();
  const third = new Store(c, name),
    last = new World(third);
  last.safety.restore(true);
  expect(last.safety.armed).toBe(false);
  third.db.close();
});
it("A56 A57 A58 A75 authenticated private notification and shared limits", async () => {
  const { w, o, m, db } = setup();
  m.physical[0] = w.stack(iron, 64);
  w.survey();
  const sender = randomUUID(),
    messages: string[] = [],
    reply = async (s: string) => {
      messages.push(s);
    };
  const owner = o.trust({
    uuid: sender,
    enabled: true,
    permissions: {
      channels: ["PUBLIC", "WHISPER", "WEB"],
      actions: ["QUERY", "ORDER", "CANCEL_OWN"],
      modes: ["DYNAMIC"],
      fixedLabels: [],
    },
    expires: null,
  });
  const msg = { sender, text: "!sb get iron_ingot 5", verified: true };
  for (const patch of [
    { verified: false },
    { self: true },
    { forwarded: true },
    { text: "hi !sb get iron_ingot 5" },
  ])
    await o.receive("PUBLIC", { ...msg, ...patch }, reply);
  await o.receive("PUBLIC", msg);
  expect(messages).toEqual([]);
  await o.receive("PUBLIC", msg, reply);
  const id = db.one("select id from orders").id;
  o.tick(id);
  o.tick(id);
  await o.notifyReady();
  expect(messages[1]).toContain("OUT2");
  await o.receive(
    "WHISPER",
    { sender, text: "查询 铁锭", verified: true },
    reply,
  );
  expect(messages[2]).toContain("59");
  o.cfg.requestLimitPerMinute = 1;
  const body = o.parse("get 铁锭 1", "WHISPER");
  expect(() =>
    o.submit(
      body,
      owner,
      "WEB",
      "another",
      o.preview(body, owner, "WEB").previewId,
    ),
  ).toThrow("LIMIT");
});
it("A70 A71 A72 partial order cancellation preserves confirmed output", () => {
  const { w, m, o } = setup();
  m.physical[0] = w.stack(iron, 64);
  m.physical[1] = w.stack(iron, 8);
  w.survey();
  const id = o.submit(
    o.parse("order create iron_ingot 70 dynamic", "CONSOLE"),
    "admin",
    "CONSOLE",
    "partial",
  );
  o.tick(id);
  expect(w.box("OUT2").physical[0]?.count).toBe(64);
  o.cancel(id, "admin", o.get(id).version);
  expect(o.get(id).status).toBe("PARTIAL");
  expect(w.inventory()[0].reserved).toBe(0);
});
it("A94 food-only authority ends when full", () => {
  const { life, g, w } = setup();
  life.food = 19;
  life.reserve = w.stack("minecraft:bread", 10);
  life.origin = "SUPPLY";
  g.stop();
  life.tick();
  expect(life.food).toBe(19);
  life.foodOnly = true;
  life.tick();
  expect(life.food).toBe(20);
  expect(life.foodOnly || g.armed).toBe(false);
});
it("A03 old snapshots survive unload and cannot overwrite a new generation", () => {
  const { db, w, m } = setup();
  m.physical[0] = w.stack(iron, 5);
  w.survey();
  w.retire(m, false);
  expect(w.inventory()[0].uncertain).toBe(5);
  w.retire(m, true);
  const next = new World(db);
  expect(next.box("M1").generation).toBe(2);
  expect(w.scan(m)).toBe(false);
  expect(next.inventory()).toHaveLength(0);
});
it("A49 reverse transfers cool only the same pair and variant", () => {
  const { w, m, clock } = setup(),
    b = w.box("M2"),
    x = w.stack(iron, 5);
  b.category = "iron";
  m.physical[0] = x;
  w.survey();
  for (const [a, d] of [
    [m, b],
    [b, m],
    [m, b],
  ]) {
    w.execute({
      a,
      b: d,
      i: 0,
      j: 0,
      n: 5,
      v: x.variantId,
      av: a.version,
      bv: d.version,
    });
    clock.t += 100;
  }
  expect(w.coolPair(b, m, x)).toBe(true);
  expect(w.coolPair(b, m, w.stack("minecraft:flint", 1))).toBe(false);
  clock.t += 1800000;
  expect(w.coolPair(b, m, x)).toBe(false);
});
it("A84 A85 A87 A89 A90 A92 repeated death callbacks and different cargo outcomes", () => {
  const { life, w, db } = setup();
  life.profile.death.home.enabled = true;
  life.profile.death.resumeAfterVerifiedDeath = true;
  w.bag = w.stack(iron, 3);
  expect(life.death(w.bag, false, [2, 64, 4], true, "one").armed).toBe(true);
  expect(() => life.death(w.bag, false, [2, 64, 4], true, "one")).toThrow();
  expect(life.homeCalls).toBe(1);
  expect(life.death(null, true, undefined, true, "two").unaccounted).toBe(3);
  expect(db.rows("select * from death_cases")).toHaveLength(2);
  expect(w.safety.latch).toBe("REVIEW");
});
import { Queue } from "../../src/queue.js";
it("A15 A19 A20 scan deduplication, pause and fairness", async () => {
  const { w, g } = setup(),
    queue = new Queue(w),
    id = queue.add("SCAN");
  expect(queue.add("SCAN")).toBe(id);
  for (const a of w.boxes) queue.add("RESCAN", { uid: a.uid });
  queue.add("RESCAN");
  g.stop("PAUSE");
  expect(queue.claim(true)).toBeUndefined();
  g.stop();
  for (let i = 0; i < 10; i++) {
    const job = queue.claim(true)!;
    expect(job.kind).toBe("RESCAN");
    await queue.run(job);
  }
  const due = queue.claim(true)!;
  expect(due.id).toBe(id);
  await queue.run(due);
  expect(queue.length).toBe(1);
});
it("A07 A08 stale full storage cannot justify overflow or a new binding", () => {
  const { w, m, a, clock } = setup();
  a.physical[0] = w.stack(iron, 10);
  a.physical[1] = w.stack("minecraft:oak_log", 2);
  m.physical.fill(w.stack(iron, 64));
  const spare = w.box("M2");
  spare.physical.fill(w.stack(iron, 64));
  w.survey();
  expect(w.plan()?.b.id).toBe("O1");
  w.event(m, true);
  m.physical[2] = w.stack(iron, 60);
  expect(w.plan()?.b.id).toBe("W1");
  expect(w.preview().moves.map((move) => move.dst)).toEqual(["W1"]);
  spare.physical.fill(null);
  w.scan(spare);
  expect(w.plan()?.b.id).toBe("W1");
  w.event(m, false);
  clock.t = 4000;
  w.scan(m);
  expect(w.plan()?.b.id).toBe("W1");
  clock.t = 30000;
  w.scan(a);
  expect(w.plan()).toMatchObject({ b: { id: "M1" }, j: 2, n: 4 });
});
it("A08 a verified partial stack remains usable beside a busy peer", () => {
  const { w, m, a } = setup();
  const spare = w.box("M2");
  spare.category = m.category;
  a.physical[0] = w.stack(iron, 8);
  m.physical[0] = w.stack(iron, 45);
  spare.physical[1] = w.stack(iron, 60);
  w.survey();
  w.event(m, true);
  expect(w.plan()).toMatchObject({ b: { id: "M2" }, j: 1, n: 4 });
  expect(w.preview().moves.map((move) => move.count)).toEqual([4]);
});
