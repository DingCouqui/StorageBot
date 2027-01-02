import { EventEmitter } from "node:events";
import type { Bot } from "mineflayer";
import { it, expect, afterEach } from "vitest";
import { config } from "../../src/config.js";
import { Store } from "../../src/store.js";
import { World, type Slots } from "../../src/world.js";
import { confirmedPaperLeg } from "../../src/adapters/paper-click.js";

const stores: Store[] = [];
afterEach(() => {
  for (const s of stores.splice(0)) s.db.close();
});

function harness(restock = false) {
  const db = new Store(config(), ":memory:");
  stores.push(db);
  const w = new World(db, () => 100);
  const a = w.box("IN"),
    b = w.box("M1");
  const source = w.stack(
    restock ? "minecraft:bread" : "minecraft:iron_ingot",
    64,
  );
  a.physical[2] = source;
  w.survey();
  const task = "test",
    count = 5;
  if (restock) {
    db.run(
      "insert into survival_actions values(?,?,1,'RESTOCK',null,?,?,null,100,'INTENT',?,null)",
      task,
      w.c.warehouse.id,
      source.variantId,
      count,
      JSON.stringify({ containerId: a.uid, slot: 2 }),
    );
  } else {
    db.run(
      "insert into tasks(id,warehouse_id,kind,priority,dedupe_key,config_version,status,payload_json,due_ms,created_ms,updated_ms) values(?,?,'TRANSFER',1,'test',?,'RUNNING','{}',0,0,0)",
      task,
      w.c.warehouse.id,
      w.c.version,
    );
    db.run(
      "insert into transfers values(?,?,?,2,?,?,0,?,?,0,0,'PLANNED','{}')",
      task,
      source.variantId,
      a.uid,
      a.version,
      b.uid,
      b.version,
      count,
    );
  }
  const client = new EventEmitter();
  const cap = a.slots.length;
  const view = {
    id: 3,
    slots: [...a.slots, ...Array(36).fill(null)] as Slots,
    cursor: null as Slots[number],
  };
  const controller = new AbortController();
  const clicks: number[] = [];
  const state = { fault: "", at: 1, valid: true };
  const bot = {
    currentWindow: { id: 3, inventoryStart: cap },
    _client: Object.assign(client, {
      write(name: string, p: { slot: number; mouseButton: number }) {
        expect(name).toBe("window_click");
        clicks.push(p.slot);
        const fault = clicks.length === state.at ? state.fault : "";
        if (fault === "send") throw Error("SEND");
        if (fault === "disconnect") return controller.abort();
        if (fault === "revoke") state.valid = false;
        const packet = {
          windowId: 3,
          items: Array(cap + 36).fill(null),
          carriedItem: null,
        };
        // Emit the rejected snapshot before a later update happens to look correct.
        if (fault === "rollback") client.emit("window_items", packet);
        const i = p.slot,
          hand = view.cursor,
          old = view.slots[i];
        if (!hand) {
          view.cursor = old;
          view.slots[i] = null;
        } else {
          const n = p.mouseButton ? 1 : hand.count;
          view.slots[i] = { ...hand, count: (old?.count ?? 0) + n };
          view.cursor =
            hand.count === n ? null : { ...hand, count: hand.count - n };
        }
        if (fault === "window") packet.windowId++;
        if (fault === "replace") bot.currentWindow = { ...bot.currentWindow };
        if (fault === "other") view.slots[1] = source;
        client.emit("window_items", packet);
      },
    }),
  };
  const options = {
    bot: bot as unknown as Bot,
    w,
    db,
    task,
    seq: 0,
    a,
    take: true,
    index: 2,
    count,
    signal: controller.signal,
    inspect: () => view,
    valid: () => state.valid,
    restock,
  };
  const run = (overrides: Partial<typeof options> = {}) =>
    confirmedPaperLeg({ ...options, ...overrides });
  const steps = () => db.rows("select * from transfer_steps order by seq");
  return { db, view, cap, state, clicks, client, run, steps, b, source };
}

it.each([false, true])(
  "A10 A42 recorded split and deposit or return (%s)",
  async (returning) => {
    const { db, view, cap, clicks, run, steps, b } = harness();
    const seq = await run();
    expect(seq).toBe(7);
    expect(view.slots[2]?.count).toBe(59);
    expect(view.slots[cap]?.count).toBe(5);
    expect(view.cursor).toBeNull();
    db.run("update transfers set taken=planned,phase='IN_TRANSIT'");
    if (!returning) view.slots.fill(null, 0, cap);
    const put = {
      seq,
      take: false,
      ...(returning ? { returning: true } : { a: b, index: 0 }),
    };
    expect(await run(put)).toBe(9);
    expect(view.slots[returning ? 2 : 0]?.count).toBe(returning ? 64 : 5);
    expect(view.slots[cap]).toBeNull();
    expect(steps().every((s) => s.confirmed_ms === 100)).toBe(true);
    expect(steps().at(-1)?.action).toBe(returning ? "RETURN" : "PUT");
    view.slots[cap] = { ...view.slots[returning ? 2 : 0]!, count: 5 };
    view.slots[returning ? 2 : 0] = null;
    await expect(run(put)).rejects.toThrow("STALE_PLAN");
    expect(clicks).toHaveLength(9);
  },
);

it.each([
  "send",
  "disconnect",
  "revoke",
  "rollback",
  "window",
  "replace",
  "other",
])("A12 A13 A19 A41 stop at the first uncertain click: %s", async (fault) => {
  const { state, run, steps, clicks, client } = harness();
  state.fault = fault;
  state.at = 3;
  await expect(run()).rejects.toThrow();
  expect(clicks).toHaveLength(3);
  expect(steps().map((s) => s.confirmed_ms)).toEqual([100, 100, null]);
  expect(client.listenerCount("window_items")).toBe(0);
});

it("A15 A55 intent failure rolls back phase and sends no click", async () => {
  const { db, run, clicks } = harness();
  db.db.exec(
    "create trigger fail before insert on transfer_steps begin select raise(abort,'disk'); end",
  );
  await expect(run()).rejects.toThrow("disk");
  expect(db.one("select phase from transfers").phase).toBe("PLANNED");
  expect(clicks).toHaveLength(0);
});

it.each([false, true])(
  "A98 A100 restock receipt cannot be replayed, interrupted=%s",
  async (interrupted) => {
    const { db, run, clicks, state, cap, view, source } = harness(true);
    if (interrupted) {
      state.fault = "disconnect";
      state.at = 2;
      await expect(run()).rejects.toThrow();
    } else {
      expect(await run()).toBe(7);
      expect(view.slots[cap + 35]?.count).toBe(5);
    }
    const evidence = JSON.parse(
      db.one("select before_json from survival_actions").before_json,
    );
    expect(evidence.receipt.seq).toBe(interrupted ? 1 : 7);
    expect(evidence.pending?.seq).toBe(interrupted ? 2 : undefined);
    view.slots.fill(null);
    view.slots[2] = source;
    view.cursor = null;
    await expect(
      run({ signal: new AbortController().signal }),
    ).rejects.toThrow();
    expect(clicks).toHaveLength(interrupted ? 2 : 7);
  },
);
