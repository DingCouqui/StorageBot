import mineflayer from "mineflayer";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import { randomUUID } from "node:crypto";
import { Vec3 } from "vec3";
import { check, config, walk } from "../config.js";
import { Store } from "../store.js";
import { World, keys, snap, same, type Box, type Move } from "../world.js";
import { capacity, type Stack } from "../items/index.js";
import { coords, fields } from "./mineflayer.js";
import { testEndpoint } from "./paper-endpoint.js";
import { inventoryGuard } from "./paper-inventory.js";
import { confirmedPaperLeg } from "./paper-click.js";

const profile = "paper-sort-2641";
const version =
  "7efa587fa93e41e7cfa39d63327cd7f94305f3598850e075cd697687dc488df5";
const [action, id, revision, stage] = process.argv.slice(2);
const live = action === "arm";
const authorized = () =>
  live &&
  id === profile &&
  revision === version &&
  process.env.STORAGEBOT_ALLOW_WRITE === "true";
async function main() {
  check(action === "observe" || authorized(), "NOT_ARMED");
  const e = await testEndpoint();
  process.env.MC_VERSION = e.version;
  const c = config(
    {
      STORAGEBOT_MODE: live ? "live" : "observe",
      STORAGEBOT_CONFIG: "config/local.sort.yaml",
      STORAGEBOT_DB: "data/" + profile + ".sqlite",
      STORAGEBOT_ALLOW_WRITE: process.env.STORAGEBOT_ALLOW_WRITE,
      MC_VERSION: e.version,
      MC_HOST: e.host,
      MC_PORT: String(e.port),
      MC_AUTH: "offline",
      MC_USERNAME: e.username,
    },
    "local.sort",
  );
  check(c.version === version && c.warehouse.id === profile, "PROFILE");
  const db = new Store(c, c.db),
    w = new World(db),
    g = w.safety,
    epoch = g.epoch;
  check(
    !w.revision &&
      !g.blocks.length &&
      g.latch === "NONE" &&
      !db.one("select * from reservations"),
    "LOCKED",
  );
  if (live)
    check(
      db.one("select id from scan_sessions where state='COMPLETE'"),
      "NEED_SURVEY",
    );
  const bot = mineflayer.createBot({
    ...e,
    auth: "offline",
    physicsEnabled: false,
    respawn: false,
    hideErrors: true,
    logErrors: false,
  });
  const abort = new AbortController(),
    signal = abort.signal;
  let sampled = false,
    armed = false;
  const stop = () => {
    armed = false;
    g.disconnect();
    abort.abort();
  };
  bot.once("end", stop);
  bot.on("error", stop);
  bot.once("death", stop);
  bot.on("health", () => {
    sampled = true;
  });
  const center = (a: Box) => new Vec3(...a.at).offset(0.5, 0.5, 0.5);
  const near = () =>
    Object.values(bot.entities).some(
      (p) =>
        p !== bot.entity &&
        p.type === "player" &&
        w.boxes.some(
          (a) => p.position.distanceTo(center(a)) <= c.policy.nearPlayerRadius,
        ),
    );
  const guard = () => {
    signal.throwIfAborted();
    check(
      g.connected &&
        g.epoch === epoch &&
        g.latch === "NONE" &&
        sampled &&
        bot.health === 20 &&
        bot.food === 20 &&
        bot.version === e.version &&
        bot.game.dimension === "overworld",
      "UNSAFE",
    );
    const pos = bot.entity.position;
    check(
      String(coords(pos)) === String(c.warehouse.home) &&
        walk(c.warehouse, coords(pos)),
      "WRONG_POSITION",
    );
    check(
      !bot.heldItem && !bot.inventory.slots[45] && !bot.inventory.selectedItem,
      "HANDS",
    );
    for (const a of w.boxes)
      check(
        bot.blockAt(new Vec3(...a.at))?.name === "barrel" &&
          pos.offset(0, 1.62, 0).distanceTo(center(a)) < 4,
        "BARREL",
      );
    check(!near(), "PLAYER_ACTIVE");
  };
  const inventory = () =>
    bot.inventory.slots.slice(9, 45).map((item, i) =>
      item
        ? w.stack(
            "minecraft:" + item.name,
            item.count,
            fields(item),
            item.stackSize,
            "inventory:" + (9 + i),
            bot.version,
          )
        : null,
    );
  let verifyInventory: ReturnType<typeof inventoryGuard>;
  const inspect = (a: Box) => {
    const win = bot.currentWindow;
    check(
      win && win.inventoryStart === 27 && win.slots.length === 63,
      "WINDOW_MISMATCH",
    );
    const convert = (x: typeof win.selectedItem, i: number) =>
      x
        ? w.stack(
            "minecraft:" + x.name,
            x.count,
            fields(x),
            x.stackSize,
            a.uid + ":" + i,
            bot.version,
          )
        : null;
    return {
      id: win.id,
      slots: win.slots.map(convert),
      cursor: convert(win.selectedItem, -1),
    };
  };
  async function open(a: Box, cargo: Stack | null) {
    guard();
    if (!live) verifyInventory(inventory());
    check(
      !bot.currentWindow &&
        !a.active &&
        w.now() >= a.cool &&
        g.allows(keys(a), "OPEN"),
      "BUSY",
    );
    const p = new Vec3(...a.at);
    await bot.lookAt(p.offset(0.5, 0.65, 0.92), true);
    guard();
    check(bot.blockAtCursor(4)?.position.equals(p), "SIGHT_" + a.id);
    const [win, [packet]] = await Promise.all([
      bot.openContainer(bot.blockAt(p)!),
      once(bot._client, "window_items", { signal: AbortSignal.timeout(6000) }),
    ]);
    guard();
    check(
      win.id === packet.windowId &&
        Object.is(win, bot.currentWindow) &&
        win.type === "minecraft:generic_9x3" &&
        packet.carriedItem !== undefined,
      "WINDOW_MISMATCH",
    );
    const view = inspect(a);
    check(!view.cursor, "CARGO");
    if (live)
      check(same(view.slots.slice(27), [cargo, ...Array(35).fill(null)]), "CARGO");
    else {
      check(!cargo, "CARGO");
      verifyInventory(view.slots.slice(27));
    }
    return { win, slots: view.slots.slice(0, 27) };
  }
  async function scan(
    a: Box,
    cargo: Stack | null = null,
    task: string | null = null,
  ) {
    const seq = a.dirty,
      { win, slots } = await open(a, cargo);
    a.physical = structuredClone(slots);
    check(w.scan(a, seq, task), "STALE_READ");
    win.close();
    await delay(320);
    if (!live) {
      guard();
      verifyInventory(inventory());
    }
  }
  const describe = (a: Box) => ({
    box: a.id,
    category: a.category ?? null,
    used: a.slots.filter(Boolean).length,
    items: Object.entries(
      a.slots.reduce<Record<string, number>>((sum, x) => {
        if (x) sum[x.baseId] = (sum[x.baseId] ?? 0) + x.count;
        return sum;
      }, {}),
    ),
  });
  async function survey() {
    const t = w.now();
    for (const a of w.boxes) {
      await scan(a);
      console.log(JSON.stringify(describe(a)));
    }
    db.run(
      "insert into scan_sessions values(?,?,?,?,'COMPLETE',?)",
      randomUUID(),
      profile,
      t,
      w.now(),
      JSON.stringify({ done: w.boxes.map((a) => a.id), failed: [] }),
    );
    const m = w.plan();
    console.log(
      "SURVEY",
      c.version,
      "next",
      m ? [m.a.id, m.i, m.b.id, m.j, m.n] : null,
    );
  }
  const box = (id: string) => w.boxes.find((b) => b.id === id)!;
  const cases = [
    ["IN", 0, "FREE", 0, "oak_log", 7],
    ["IN", 1, "OVER", 0, "cobblestone", 9],
    ["IN", 2, "EX", 0, "flint", 4],
    ["IN", 3, "FREE", 1, "spruce_log", 6],
    ["OVER", 0, "ROCK", 26, "cobblestone", 9],
  ] as const;
  async function transfer(m: Move, k: number) {
    const { a, b, i, n, v, av, bv } = m;
    let j = m.j;
    const x = a.slots[i];
    const [src, from, dst, to, name, count] = cases[k];
    check(
      a.id === src &&
        i === from &&
        b.id === dst &&
        j === to &&
        x?.baseId === "minecraft:" + name &&
        x.movable &&
        x.variantId === v &&
        x.count === n &&
        n === count &&
        !b.slots[j],
      "UNEXPECTED_PLAN",
    );
    if (k === 0)
      check(
        !b.category && !b.slots.some(Boolean) && x.category === "logs",
        "NOT_EMPTY",
      );
    if (k === 1)
      check(
        box("ROCK").slots.every(
          (y) => y?.baseId === x.baseId && y.count === 64,
        ),
        "NOT_FULL",
      );
    if (k === 3)
      check(
        b.category === x.category &&
          b.slots[0]?.baseId === "minecraft:oak_log" &&
          b.slots[0].count === 7 &&
          !b.slots.slice(1).some(Boolean),
        "BINDING",
      );
    const task = randomUUID(),
      t = w.now(),
      before = {
        src: snap(a.slots),
        dst: snap(b.slots),
        bag: null,
        ruleRevision: w.revision,
      };
    guard();
    check(
      authorized() && armed && !w.busy && w.fresh(a) && w.fresh(b),
      "REVOKED",
    );
    db.tx(() => {
      check(
        !db.one("select 1 from reservations") &&
          db.rows("select id from tasks").length === k,
        "STAGE",
      );
      db.run(
        "insert into tasks(id,warehouse_id,kind,priority,dedupe_key,config_version,status,payload_json,due_ms,created_ms,updated_ms) values(?,?,'TRANSFER',3,?,?,'RUNNING',?,?,?,?)",
        task,
        profile,
        task,
        c.version,
        JSON.stringify(before),
        t,
        t,
        t,
      );
      db.run(
        "insert into transfers values(?,?,?,?,?,?,?,?,?,0,0,'PLANNED',?)",
        task,
        v,
        a.uid,
        i,
        av,
        b.uid,
        j,
        bv,
        n,
        JSON.stringify(before),
      );
      for (const uid of [a.uid, b.uid].sort())
        db.run(
          "insert into reservations values(?,?,?)",
          uid,
          task,
          t + c.timing.reservationMs,
        );
      if (k === 0)
        check(
          db.run(
            "update containers set category_id=? where id=? and category_id is null",
            x.category!,
            b.uid,
          ).changes === 1,
        );
    });
    if (k === 0) b.category = x.category!;
    w.busy = true;
    let seq = 0;
    const leased = () =>
      db.rows(
        "select container_id from reservations where task_id=? and expires_ms>?",
        task,
        w.now(),
      ).length === 2;
    async function leg(take: boolean) {
      const target = take ? a : b,
        index = take ? i : j;
      const { win, slots } = await open(target, take ? null : x);
      check(same(slots, target.slots), "CHANGED");
      const valid = () => {
        guard();
        return (
          armed &&
          authorized() &&
          bot.currentWindow === win &&
          leased() &&
          w.fresh(a) &&
          w.fresh(b) &&
          !w.held(a, i) &&
          !w.held(b, j) &&
          g.allows(keys(a, i, x!), "WITHDRAW") &&
          g.allows(keys(b, j, x!), "DEPOSIT")
        );
      };
      seq = await confirmedPaperLeg({
        bot,
        w,
        db,
        task,
        seq,
        a: target,
        take,
        index,
        count: n,
        signal,
        inspect,
        valid,
      });
      check(valid() && !win.selectedItem, "CURSOR");
      win.close();
      await delay(320);
    }
    try {
      const left = a.slots.slice();
      left[i] = null;
      await leg(true);
      await scan(a, x, task);
      check(same(left, a.slots) && Number(seq) === 2, "TAKE_UNKNOWN");
      db.run(
        "update transfers set taken=planned,phase='IN_TRANSIT' where task_id=?",
        task,
      );
      if (k === 3) {
        console.log("AWAIT_PLAYER");
        const until = w.now() + 100000;
        let seen = false,
          renew = t;
        while (!seen || near() || w.now() < b.cool) {
          signal.throwIfAborted();
          check(w.now() < until && leased(), "PLAYER_TIMEOUT");
          if (w.now() - renew > 15000) {
            renew = w.now();
            check(
              db.run(
                "update reservations set expires_ms=? where task_id=? and expires_ms>?",
                renew + c.timing.reservationMs,
                task,
                renew,
              ).changes === 2,
              "LEASE",
            );
          }
          if (near() !== b.active) {
            w.event(b, near());
            seen = true;
            console.log(b.active ? "PLAYER_ACTIVE" : "COOLDOWN");
          }
          await delay(75);
        }
        await scan(a, x);
        await scan(b, x);
        check(
          same(left, a.slots) &&
            b.slots[j]?.baseId === "minecraft:birch_log" &&
            b.slots[j]?.count === 3 &&
            JSON.stringify(snap(b.slots)[0]) ===
              JSON.stringify(before.dst[0]) &&
            !b.slots.slice(2).some(Boolean) &&
            b.category === x.category,
          "PLAYER_CHANGE",
        );
        j = b.slots.findIndex(
          (d, index) =>
            capacity(x, d) >= n &&
            !w.held(b, index) &&
            g.allows(keys(b, index, x), "DEPOSIT"),
        );
        check(j === 2, "NO_SPACE");
        check(
          db.run(
            "update transfers set dst_slot=?,dst_version=?,before_json=? where task_id=? and phase='IN_TRANSIT'",
            j,
            b.version,
            JSON.stringify({
              ...before,
              originalDst: before.dst,
              dst: snap(b.slots),
            }),
            task,
          ).changes === 1,
        );
        console.log("REPLAN", to, j);
      }
      const right = b.slots.slice();
      right[j] = x;
      await leg(false);
      await scan(b, null, task);
      check(same(right, b.slots) && seq === 4 && leased(), "PUT_UNKNOWN");
      db.tx(() => {
        db.run(
          "update transfers set deposited=planned,phase='COMPLETED' where task_id=?",
          task,
        );
        db.run(
          "update tasks set status='DONE',updated_ms=? where id=?",
          w.now(),
          task,
        );
        db.run("delete from reservations where task_id=?", task);
      });
      console.log("CONFIRMED", name, n, a.id, i, b.id, j);
    } catch (err) {
      g.stop("REVIEW");
      db.run("update tasks set status='REVIEW' where id=?", task);
      db.run("update transfers set phase='REVIEW' where task_id=?", task);
      throw err;
    } finally {
      w.busy = false;
    }
  }
  try {
    await once(bot, "spawn", { signal: AbortSignal.timeout(20000) });
    g.connected = true;
    await delay(2500);
    guard();
    verifyInventory = inventoryGuard(inventory(), live);
    await survey();
    if (action === "observe" && id === "--web") {
      const { checkPaperWeb } = await import("../../tests/paper-web.js");
      await checkPaperWeb(w);
      guard();
      verifyInventory(inventory());
    }
    if (live) {
      armed = authorized() && c.mode === "live";
      const stages =
        stage === "sort"
          ? [0, 1, 2]
          : stage === "race"
            ? [3]
            : stage === "recover"
              ? [4]
              : [];
      check(stages.length, "STAGE");
      for (const k of stages) {
        const m = w.plan();
        check(m, "NO_PLAN");
        await transfer(m, k);
      }
      armed = false;
      await survey();
    }
  } finally {
    armed = false;
    bot.end();
    db.db.close();
  }
}
main().catch((e) => {
  console.error(/^[A-Z_]+$/.test(e.message) ? e.message : e.name);
  process.exitCode = 1;
});
