import { randomUUID } from "node:crypto";
import { mkdirSync, unlinkSync } from "node:fs";
import { DeathRecovery } from "../../src/adapters/death.js";
import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { config } from "../../src/config.js";
import { Store } from "../../src/store.js";
import { World, type Box } from "../../src/world.js";
import { Survival } from "../../src/survival/index.js";
import { Orders } from "../../src/requests/index.js";
import { Resident } from "../../src/adapters/resident.js";

vi.mock("../../src/adapters/paper-endpoint.js", () => ({
  testEndpoint: async () => ({
    host: "127.0.0.1",
    port: 25568,
    version: "26.1",
    username: "fixture",
  }),
}));

type Item = {
  name: string;
  count: number;
  metadata: number;
  stackSize: number;
};
type Slot = Item | null;
const cleanup: (() => void)[] = [];
afterEach(() => {
  for (const fn of cleanup.splice(0)) fn();
});

async function fixture(food = false) {
  const db = new Store(config(), ":memory:");
  const abort = new AbortController();
  cleanup.push(() => {
    abort.abort();
    db.db.close();
  });
  vi.stubEnv("MC_VERSION", "26.1");
  cleanup.push(() => vi.unstubAllEnvs());
  const clock = { t: 1000 },
    w = new World(db, () => clock.t),
    life = new Survival(w),
    o = new Orders(w);
  const a = w.box("M1");
  const stack = (n: number) =>
    w.stack("minecraft:iron_ingot", n, {}, 64, "", "26.1");
  a.physical[0] = stack(64);
  const bread = (n: number) =>
    w.stack("minecraft:bread", n, {}, 64, "", "26.1");
  if (food) w.box("FOOD-01").physical[1] = bread(48);
  w.survey();
  db.run(
    "update scan_sessions set id='survey',coverage_json=json_set(coverage_json,'$.scope','all')",
  );
  Object.assign(w.c, { sim: false, mode: "live", s: food ? w.c.s : undefined });
  w.c.warehouse.serverKey = "paper-26.4.1-local-25565";
  w.safety.armed = false;
  const inventory: Slot[] = Array(46).fill(null);
  let box = a;
  const win = {
    id: 1,
    slots: [] as Slot[],
    inventoryStart: 0,
    selectedItem: null as Slot,
  };
  const wire = new EventEmitter();
  const clicks: string[] = [];
  const flags = { busy: "", reject: 0 };
  const events = new EventEmitter(),
    invEvents = new EventEmitter();
  const consumption = { uses: 0, fail: false };
  const bot = {
    on: events.on.bind(events),
    off: events.off.bind(events),
    quickBarSlot: 0,
    clearControlStates() {},
    async look() {},
    entityAtCursor: () => null,
    setQuickBarSlot(i: number) {
      bot.quickBarSlot = i;
      bot.heldItem = inventory[36 + i];
    },
    activateItem() {
      consumption.uses++;
      if (!consumption.fail) {
        inventory[44]!.count--;
        invEvents.emit("updateSlot", 44);
      }
      life.food = bot.food = 20;
      events.emit("health");
      if (consumption.fail) queueMicrotask(() => (clock.t += 9000));
    },
    deactivateItem() {},
    version: "26.1",
    username: "fixture",
    player: { uuid: "fixture" },
    food: 20,
    health: 20,
    inventory: {
      slots: inventory,
      selectedItem: null,
      on: invEvents.on.bind(invEvents),
      off: invEvents.off.bind(invEvents),
    },
    heldItem: null as Slot,
    entity: { position: new Vec3(...a.at) },
    blockAtCursor: () => bot.currentWindow && { position: new Vec3(...box.at) },
    currentWindow: null as typeof win | null,
    _client: Object.assign(wire, {
      write(name: string, p: { slot: number; mouseButton: number }) {
        if (name !== "window_click") throw Error("UNEXPECTED_PACKET");
        clicks.push(box.id);
        if (flags.reject !== clicks.length) {
          const i = p.slot,
            old = win.slots[i],
            cursor = win.selectedItem;
          if (cursor) {
            const n = p.mouseButton ? 1 : cursor.count;
            win.slots[i] = { ...cursor, count: (old?.count ?? 0) + n };
            win.selectedItem =
              cursor.count === n
                ? null
                : { ...cursor, count: cursor.count - n };
          } else {
            win.slots[i] = null;
            win.selectedItem = old;
          }
          const cap = win.inventoryStart;

          inventory.splice(9, 36, ...win.slots.slice(cap));
        }
        wire.emit("window_items", {
          windowId: win.id,
          items: win.slots,
          carriedItem: win.selectedItem,
        });
      },
    }),
  };
  const connect = (signal: AbortSignal) =>
    new Resident(
      w,
      bot as unknown as Bot,
      {
        MC_HOST: "127.0.0.1",
        MC_PORT: "25568",
        MC_AUTH: "offline",
        MC_VERSION: "26.1",
        STORAGEBOT_ALLOW_WRITE: "true",
      },
      {
        life,
        signal,
        current: () => !signal.aborted,
        guard: () => signal.throwIfAborted(),
        cost: () => 1,
        topology: () => true,
        nearby: (b) => flags.busy === b.id,
        async visit(b: Box, _force, action, task) {
          box = b;
          if (flags.busy === b.id) return false;
          bot.entity.position = new Vec3(...b.at);
          win.id++;
          win.inventoryStart = b.slots.length;
          win.slots = [
            ...b.physical.map((x) =>
              x
                ? {
                    name: x.baseId.slice(10),
                    metadata: 0,
                    count: x.count,
                    stackSize: 64,
                  }
                : null,
            ),
            ...inventory.slice(9, 45),
          ];
          bot.currentWindow = win;
          if (!w.scan(b, b.dirty, task)) throw Error("SCAN");
          await action?.();
          box.physical = win.slots
            .slice(0, win.inventoryStart)
            .map((x) =>
              x ? (x.name === "bread" ? bread : stack)(x.count) : null,
            );
          bot.currentWindow = null;
          return true;
        },
      },
    );
  const r = connect(abort.signal);
  w.resident = r;
  await r.bind();
  r.survey("survey");
  await r.step();
  expect(clicks).toEqual([]);
  expect(w.safety.armed).toBe(false);
  r.arm();
  function order(mode: string) {
    return o.submit(
      o.parse("order create iron_ingot 5 " + mode, "CONSOLE"),
      "admin",
      "CONSOLE",
      "one",
    );
  }
  async function reconnect() {
    abort.abort();
    w.safety.disconnect();
    if (db.reviewInterrupted(clock.t)) w.safety.stop("REVIEW");
    const next = new AbortController();
    cleanup.unshift(() => next.abort());
    const runner = connect(next.signal);
    w.safety.connected = true;
    w.resident = runner;
    await runner.bind();
    for (const b of w.boxes) w.scan(b);
    runner.survey("survey");
    return runner;
  }
  return {
    r,
    w,
    db,
    a,
    o,
    order,
    inventory,
    clicks,
    flags,
    clock,
    stack,
    reconnect,
    life,
    bot,
    consumption,
    wire,
    events,
  };
}

it.each([
  ["fixed OUT", "OUT"],
  ["dynamic", "OUT2"],
])("A66 A67 A72 resident %s confirms exactly once", async (mode, label) => {
  const { r, w, db, a, o, order, inventory, clicks } = await fixture();
  const id = order(mode);
  for (let i = 0; i < 5; i++) await r.step();
  expect(db.rows("select phase,taken,deposited from transfers")).toEqual([
    { phase: "COMPLETED", taken: 5, deposited: 5 },
  ]);
  expect(o.get(id).status).toBe("DELIVERED");
  expect(a.physical[0]?.count).toBe(59);
  expect(w.box(label).physical[0]?.count).toBe(5);
  expect(inventory[9]).toBeNull();
  expect(clicks).toEqual([...Array(7).fill("M1"), label, label]);
  expect(db.rows("select * from reservations")).toHaveLength(0);
});
it("A70 A71 cancellation after take only returns to the verified source", async () => {
  const { r, db, a, o, order, inventory, clicks } = await fixture();
  const id = order("fixed OUT");
  await r.step();
  expect(inventory[9]?.count).toBe(5);
  o.cancel(id, "admin", o.get(id).version);
  for (let i = 0; i < 4; i++) await r.step();
  expect(o.get(id).status).toBe("CANCELLED");
  expect(a.physical[0]?.count).toBe(64);
  expect(inventory[9]).toBeNull();
  expect(clicks).toEqual(Array(9).fill("M1"));
  expect(db.one("select state from order_allocations").state).toBe("RETURNED");
});
it("A69 output changed after take never triggers a replacement shipment", async () => {
  const { r, w, order, o, inventory, clicks, stack } = await fixture();
  const id = order("fixed OUT");
  await r.step();
  w.box("OUT").physical[1] = stack(1);
  for (let i = 0; i < 4; i++) await r.step();
  expect(o.get(id).status).toBe("REVIEW");
  expect(inventory[9]?.count).toBe(5);
  expect(clicks).toHaveLength(7);
  expect(w.safety.armed).toBe(false);
});

it.each([1, 2])(
  "A51 A72 reconnect after confirmed leg %i must not replay it",
  async (legs) => {
    const { r, reconnect, w, order, o, clicks, inventory } = await fixture();
    const id = order("fixed OUT");
    for (let i = 0; i < legs; i++) await r.step();
    const next = await reconnect();
    expect(w.safety.armed).toBe(false);
    await r.step();
    expect(clicks).toHaveLength(legs === 1 ? 7 : 9);
    for (let i = 0; i < 4; i++) await next.step();
    expect(o.get(id).status).toBe("DELIVERED");
    expect(clicks).toHaveLength(9);
    expect(inventory[9]).toBeNull();
  },
);
it("A08 A11 player at output after take freezes clicks through cooldown", async () => {
  const { r, w, order, o, clicks, flags, clock } = await fixture();
  const id = order("fixed OUT");
  await r.step();
  flags.busy = "OUT";
  await r.step();
  flags.busy = "";
  clock.t += 3000;
  await r.step();
  clock.t += 29999;
  await r.step();
  expect(clicks).toHaveLength(7);
  clock.t += 3001;
  for (const b of w.boxes) w.scan(b);
  for (let i = 0; i < 4; i++) await r.step();
  expect(o.get(id).status).toBe("DELIVERED");
  expect(clicks).toHaveLength(9);
});
it("A12 A55 A72 disconnect between intent and receipt freezes the order and claim once", async () => {
  const { r, db, order, o, reconnect, w, clicks } = await fixture();
  const id = order("fixed OUT");
  await r.step();
  db.run(
    "update transfer_steps set confirmed_ms=null,after_json=null where seq=7",
  );
  const next = await reconnect();
  const version = o.get(id).version;
  expect(db.reviewInterrupted(w.now())).toBe(true);
  await next.step();
  expect(o.get(id)).toMatchObject({ status: "REVIEW", version });
  expect(db.one("select state from output_claims").state).toBe("REVIEW");
  expect(db.rows("select * from reservations")).toHaveLength(2);
  expect(w.safety.latch).toBe("REVIEW");
  expect(clicks).toHaveLength(7);
});

it.each([true, false])(
  "A76 A78 A82 resident replenishes then requires both consumption receipts, missing=%s",
  async (fail) => {
    const { r, w, life, bot, db, inventory, consumption } = await fixture(true);
    await r.step();
    expect(life.reserve?.count).toBe(32);
    expect(inventory[44]?.count).toBe(32);
    expect(w.box("FOOD-01").physical[1]?.count).toBe(16);
    expect(consumption.uses).toBe(0);
    life.food = bot.food = 19;
    consumption.fail = fail;
    await r.step();
    await r.step();
    expect(consumption.uses).toBe(1);
    expect(life.reserve?.count).toBe(fail ? 32 : 31);
    expect(bot.quickBarSlot).toBe(0);
    expect(
      db.one("select state,actual from survival_actions where kind='EAT'"),
    ).toEqual(
      fail
        ? { state: "REVIEW", actual: null }
        : { state: "CONFIRMED", actual: 1 },
    );
    expect(w.safety.armed).toBe(!fail);
  },
);

it.each([false, true])(
  "A84 A91 duplicate death notifications, second confirmed life=%s",
  async (revived) => {
    const { w, life, bot, wire, events, db, r } = await fixture(true);
    let requests = 0;
    const b = Object.assign(bot, {
      game: { dimension: "overworld" },
      respawn() {
        requests++;
      },
    });
    const death = new DeathRecovery(
      w,
      life,
      b as unknown as Bot,
      () => true,
      () => true,
    );
    wire.emit("window_items", { windowId: 0, items: Array(46).fill(null) });
    death.sample(true);
    bot.health = 0;
    const grant = r.deathGrant();
    expect(grant).toBeTruthy();
    const inspect = async () => {
      throw Error("UNEXPECTED");
    };
    const first = death.recover(grant, false, inspect);
    await death.recover("", false, inspect);
    expect(db.rows("select * from death_cases")).toHaveLength(1);
    if (revived) {
      events.emit("respawn");
      bot.health = 20;
      events.emit("health");
      death.spawn();
      bot.health = 0;
      await death.recover("", false, inspect);
    } else w.safety.stop("PAUSE");
    await first;
    expect(requests).toBe(0);
    expect(
      db.rows("select phase from death_cases").map((x) => x.phase),
    ).toEqual(revived ? ["REVIEW", "REVIEW"] : ["REVIEW"]);
    expect(w.safety.armed).toBe(false);
  },
);

it.each([1, 2, 3, 4, 5, 6, 7, 8, 9])(
  "A12 A13 A41 server rejects order click %i",
  async (reject) => {
    const { r, w, order, o, flags, db, clicks } = await fixture();
    const id = order("fixed OUT");
    flags.reject = reject;
    for (let i = 0; i < 5; i++) await r.step();
    expect(clicks).toHaveLength(reject);
    expect(
      db.rows("select seq from transfer_steps where confirmed_ms is null"),
    ).toEqual([{ seq: reject }]);
    expect(db.one("select phase from transfers").phase).toBe("REVIEW");
    expect(db.one("select delivered from order_lines").delivered).toBe(0);
    expect(o.get(id).status).toBe("REVIEW");
    expect(w.safety.armed).toBe(false);
  },
);

it("A11 A42 resident replans a full target after take and deposits only once", async () => {
  const { r, w, a, stack, inventory, clicks, db } = await fixture();
  const input = w.box("IN"),
    spare = w.box("M2");
  input.physical[0] = stack(5);
  w.scan(input);
  await r.step();
  expect(inventory[9]?.count).toBe(5);
  a.physical.fill(stack(64));
  for (let i = 0; i < 6; i++) await r.step();
  expect(clicks).toEqual(["IN", "IN", "M2", "M2"]);
  expect(inventory[9]).toBeNull();
  expect(input.physical[0]).toBeNull();
  expect(spare.physical[0]?.count).toBe(5);
  expect(spare.category).toBe("iron");
  expect(db.one("select phase from transfers").phase).toBe("COMPLETED");
});

it.each([false, true])(
  "A12 A52 A72 reopen SQLite with outstanding order, lost receipt=%s",
  async (missing) => {
    const { db, w, r, order } = await fixture();
    const id = order("fixed OUT");
    await r.step();
    if (missing)
      db.run("update transfer_steps set after_json=null where seq=7");
    mkdirSync("data", { recursive: true });
    const path = "data/" + randomUUID() + ".sqlite";
    db.backup(path);
    cleanup.push(() => unlinkSync(path));
    const restored = new Store(w.c, path);
    cleanup.unshift(() => restored.db.close());
    expect(restored.resumeIdentity).toBe("");
    expect(
      restored.one("select status from orders where id=?", id).status,
    ).toBe(missing ? "REVIEW" : "PICKING");
    expect(restored.one("select state from output_claims").state).toBe(
      missing ? "REVIEW" : "FILLING",
    );
    expect(
      restored.one("select status from tasks where kind='TRANSFER'").status,
    ).toBe(missing ? "REVIEW" : "WAITING");
    expect(restored.one("select latch from runtime_state").latch).toBe(
      missing ? "REVIEW" : "NONE",
    );
    expect(restored.rows("select * from reservations")).toHaveLength(2);
    expect(restored.rows("select * from transfer_steps")).toHaveLength(7);
  },
);

it.each(["off", "valid", "wrong"])(
  "A88 A89 A90 simulated respawn outside and fixed return: %s",
  async (mode) => {
    const { w, life, bot, wire, events, db, r, clock } = await fixture(true);
    const home = life.profile.death.home;
    home.enabled = mode !== "off";
    const commands: string[] = [];
    let inside = false,
      requests = 0;
    const sync = () =>
      wire.emit("window_items", { windowId: 0, items: Array(46).fill(null) });
    const b = Object.assign(bot, {
      oxygenLevel: 20,
      game: { dimension: "overworld" },
      blockAt: () => ({}),
      respawn() {
        requests++;
        events.emit("respawn");
        bot.health = 20;
        events.emit("health");
        death.spawn();
        sync();
      },
      chat(command: string) {
        commands.push(command);
        expect(
          db.one("select home_intent_ms from death_cases").home_intent_ms,
        ).not.toBeNull();
        if (mode === "valid") {
          inside = true;
          bot.entity.position = new Vec3(...home.expectedLanding);
        }
      },
    });
    Object.assign(b.entity, { onGround: true });
    const death = new DeathRecovery(
      w,
      life,
      b as unknown as Bot,
      () => true,
      () => inside,
    );
    clock.t = 20000;
    sync();
    death.sample(true);
    const grant = r.deathGrant();
    bot.health = 0;
    const interval = setInterval(() => (clock.t += 500), 50);
    try {
      await death.recover(grant, false, async () => {
        throw Error("UNEXPECTED");
      });
    } finally {
      clearInterval(interval);
    }
    expect(requests).toBe(1);
    expect(commands).toEqual(mode === "off" ? [] : ["/home"]);
    expect(db.one("select phase from death_cases").phase).toBe(
      mode === "valid" ? "VERIFIED" : "REVIEW",
    );
    expect(w.safety.armed).toBe(false);
  },
  10000,
);
