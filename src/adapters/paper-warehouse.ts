import mineflayer from "mineflayer";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { Vec3 } from "vec3";
import { testEndpoint } from "./paper-endpoint.js";
import { check, config, walk } from "../config.js";
import { Store } from "../store.js";
import { World, snap, type Box } from "../world.js";
import { coords, fields, exact, type ClickPort } from "./mineflayer.js";

async function main() {
  const args = process.argv.slice(2);
  const live = args[0] === "arm";
  check(live || args[0] === "observe", "OBSERVE_ONLY");
  const e = await testEndpoint();
  process.env.MC_VERSION = e.version;
  const c = config({
    STORAGEBOT_MODE: live ? "live" : "observe",
    STORAGEBOT_ALLOW_WRITE: process.env.STORAGEBOT_ALLOW_WRITE,
    STORAGEBOT_CONFIG: "config/local.yaml",
    STORAGEBOT_DB: "data/paper-test-2641.sqlite",
    MC_VERSION: e.version,
    MC_HOST: e.host,
    MC_PORT: String(e.port),
    MC_USERNAME: e.username,
    MC_AUTH: "offline",
  });
  const db = new Store(c, c.db),
    w = new World(db),
    g = w.safety;
  const src = w.box("SRC"),
    dst = w.box("DST");
  check(
    c.warehouse.id === "paper-test-2641" &&
      w.boxes.length === 2 &&
      String(src.at) === "4,-60,4" &&
      String(dst.at) === "6,-60,4" &&
      g.latch === "NONE" &&
      !g.blocks.length,
    "PROFILE",
  );
  const permit = () =>
    live &&
    c.mode === "live" &&
    process.env.STORAGEBOT_ALLOW_WRITE === "true" &&
    args[1] === c.warehouse.id &&
    args[2] === c.version &&
    c.version ===
      "57de76c0abd2e785f2e3ebebcd0094ebdfd9133b895bca693a183836f32bbe85" &&
    c.binding === db.meta.serverKey &&
    w.revision === 0;
  if (live)
    check(
      permit() &&
        db.one("select id from scan_sessions where state='COMPLETE'") &&
        !db.one("select id from tasks") &&
        !db.one("select task_id from reservations"),
      "NOT_ARMED",
    );
  const bot = mineflayer.createBot({
    ...e,
    auth: "offline",
    respawn: false,
    physicsEnabled: false,
    hideErrors: true,
    logErrors: false,
  });
  let dead = false,
    seenHealth = false;
  const epoch = g.epoch;
  let armed = false;
  let task = "",
    seq = 0;
  const leases = () =>
    db.rows(
      "select container_id from reservations where task_id=? and expires_ms>?",
      task,
      w.now(),
    ).length === 2;
  const abort = new AbortController();
  const stop = () => {
    dead = true;
    g.disconnect();
    abort.abort();
  };
  bot.on("entityMoved", (x) => {
    if (
      x.type === "player" &&
      x !== bot.entity &&
      [src, dst].some((a) => x.position.distanceTo(new Vec3(...a.at)) < 5)
    )
      stop();
  });
  bot.on("error", stop);
  bot.once("end", stop);
  bot.once("death", stop);
  bot.on("health", () => {
    seenHealth = true;
  });
  const guard = () => {
    const pos = bot.entity.position;
    check(
      !dead &&
        g.connected &&
        g.latch === "NONE" &&
        seenHealth &&
        bot.health === 20 &&
        bot.food === 20 &&
        bot.version === "26.1" &&
        bot.game.dimension === "overworld" &&
        String(coords(pos)) === "5,-60,2" &&
        walk(c.warehouse, coords(pos)),
      "UNSAFE",
    );
    check(
      !bot.heldItem && !bot.inventory.slots[45] && !bot.inventory.selectedItem,
      "HANDS",
    );
    for (const a of [src, dst]) {
      const p = new Vec3(...a.at);
      check(
        bot.blockAt(p)?.name === "barrel" &&
          pos.offset(0, 1.62, 0).distanceTo(p.offset(0.5, 0.5, 0.5)) < 4,
        "BARREL",
      );
      check(
        !Object.values(bot.entities).some(
          (x) =>
            x !== bot.entity &&
            x.type === "player" &&
            x.position.distanceTo(p.offset(0.5, 0.5, 0.5)) < 5,
        ),
        "PLAYER_ACTIVE",
      );
    }
  };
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
  async function open(a: Box) {
    guard();
    check(!bot.currentWindow, "BUSY");
    const p = new Vec3(...a.at);
    await bot.lookAt(p.offset(0.5, 0.5, 0.5), true);
    guard();
    check(bot.blockAtCursor(4)?.position.equals(p), "LINE_OF_SIGHT");
    const sync = once(bot._client, "window_items", {
      signal: AbortSignal.timeout(6000),
    });
    const [win, [packet]] = await Promise.all([
      bot.openContainer(bot.blockAt(p)!),
      sync,
    ]);
    guard();
    console.log(a.id, win.type, win.inventoryStart);
    check(
      win.id === packet.windowId &&
        Object.is(win, bot.currentWindow) &&
        win.type === "minecraft:generic_9x3" &&
        packet.carriedItem !== undefined &&
        !win.selectedItem,
      "WINDOW_MISMATCH",
    );
    return win;
  }
  async function read(a: Box, transport = 0, task: string | null = null) {
    const win = await open(a),
      state = inspect(a);
    check(
      !state.cursor &&
        !state.slots.slice(28).some(Boolean) &&
        (state.slots[27]?.count ?? 0) === transport,
      "TRANSPORT",
    );
    if (transport)
      check(
        state.slots[27]?.baseId === "minecraft:cobblestone" &&
          state.slots[27]?.movable,
        "TRANSPORT_ITEM",
      );
    a.physical = structuredClone(state.slots.slice(0, 27));
    check(w.scan(a, a.dirty, task), "SCAN");
    console.log(
      a.id,
      snap(a.slots).flatMap((x, i) =>
        x ? [[i, a.slots[i]?.baseId, x[1], a.slots[i]?.recognition]] : [],
      ),
      "transport",
      transport,
    );
    win.close();
    await delay(400);
  }
  const checkContents = (a: Box, n: number) => {
    const x = a.slots[0];
    check(
      !a.slots.slice(1).some(Boolean) &&
        (n === 0
          ? !x
          : x?.baseId === "minecraft:cobblestone" &&
            x.movable &&
            x.recognition === "VANILLA" &&
            x.maxStack === 64 &&
            x.count === n),
      "CONTENTS_CHANGED",
    );
  };
  async function leg(a: Box, take: boolean) {
    const win = await open(a);
    const x = inspect(a),
      idx = take ? 0 : 27;
    check(
      !x.cursor &&
        JSON.stringify(snap(x.slots.slice(0, 27))) ===
          JSON.stringify(snap(a.slots)) &&
        !x.slots.slice(28).some(Boolean) &&
        (take
          ? !x.slots[27]
          : x.slots[27]?.count === 5 &&
            x.slots[27].variantId === src.slots[0]?.variantId) &&
        x.slots[idx]?.movable,
      "STALE_PLAN",
    );
    const valid = () => {
      guard();
      return (
        permit() &&
        armed &&
        g.epoch === epoch &&
        g.connected &&
        g.latch === "NONE" &&
        w.fresh(src) &&
        w.fresh(dst) &&
        !g.blocks.length &&
        w.busy &&
        leases() &&
        bot.currentWindow === win &&
        win.id === x.id
      );
    };
    const port: ClickPort = {
      current: () => inspect(a),
      valid,
      intent(slot, button, expected, cursor) {
        check(valid() && (slot === 0 || slot === 27), "REVOKED");
        db.run(
          "insert into transfer_steps values(?,?,?,?,null,?,null)",
          task,
          ++seq,
          take ? "TAKE" : "PUT",
          w.now(),
          JSON.stringify({
            slot,
            button,
            before: inspect(a),
            expected: snap(expected),
            cursor,
          }),
        );
      },
      async serverObservation(signal) {
        const [p] = await once(bot._client, "window_items", { signal });
        check(
          p.windowId === win.id &&
            p.items.length === 63 &&
            p.carriedItem !== undefined &&
            valid(),
          "ACK_UNKNOWN",
        );
        return structuredClone(inspect(a));
      },
      async clickWindow(slot, mouseButton, mode) {
        check(valid() && (slot === 0 || slot === 27) && mode === 0, "REVOKED");
        // Request an authoritative full container resync on the actual in-window click.
        // No client slot prediction, outside-window clicks or extra probe clicks.
        bot._client.write("window_click", {
          windowId: win.id,
          stateId: -1,
          slot,
          mouseButton,
          mode,
          changedSlots: [],
          cursorItem: null,
        });
      },
      confirm() {
        check(valid(), "REVOKED");
        check(
          db.run(
            "update transfer_steps set confirmed_ms=?,after_json=? where task_id=? and seq=? and confirmed_ms is null",
            w.now(),
            JSON.stringify(inspect(a)),
            task,
            seq,
          ).changes === 1,
        );
      },
    };
    db.run(
      "update transfers set phase=? where task_id=?",
      take ? "WITHDRAWING" : "DEPOSITING",
      task,
    );
    await exact(
      port,
      27,
      0,
      0,
      5,
      take,
      AbortSignal.any([abort.signal, AbortSignal.timeout(8000)]),
    );
    check(!win.selectedItem && valid(), "CURSOR_OCCUPIED");
    win.close();
    await delay(450);
  }
  async function transfer() {
    guard();
    check(
      permit() &&
        w.fresh(src) &&
        w.fresh(dst) &&
        src.role === "INPUT" &&
        dst.role === "STORAGE" &&
        w.plan()?.b === dst &&
        w.plan()?.a === src,
      "NOT_ARMED",
    );
    checkContents(src, 64);
    checkContents(dst, 0);
    const before = JSON.stringify({
      src: snap(src.slots),
      dst: snap(dst.slots),
      bag: null,
      ruleRevision: w.revision,
    });
    const id = randomUUID(),
      now = w.now();
    db.tx(() => {
      check(!db.one("select id from tasks"), "ALREADY_ATTEMPTED");
      db.run(
        "insert into tasks(id,warehouse_id,kind,priority,dedupe_key,config_version,status,payload_json,due_ms,created_ms,updated_ms) values(?,?,'TRANSFER',1,'paper-once',?,'RUNNING',?,?,?,?)",
        id,
        c.warehouse.id,
        c.version,
        before,
        now,
        now,
        now,
      );
      db.run(
        "insert into transfers values(?,?,?,0,?,?,0,?,5,0,0,'PLANNED',?)",
        id,
        src.slots[0]!.variantId,
        src.uid,
        src.version,
        dst.uid,
        dst.version,
        before,
      );
      for (const uid of [src.uid, dst.uid].sort())
        db.run("insert into reservations values(?,?,?)", uid, id, now + 60000);
    });
    task = id;
    armed = true;
    w.busy = true;
    try {
      await leg(src, true);
      await read(src, 5, id);
      checkContents(src, 59);
      db.run(
        "update transfers set taken=5,phase='IN_TRANSIT' where task_id=?",
        id,
      );
      await leg(dst, false);
      await read(dst, 0, id);
      checkContents(dst, 5);
      await read(src, 0, id);
      checkContents(src, 59);
      check(
        src.slots[0]?.variantId === dst.slots[0]?.variantId &&
          !bot.inventory.slots.slice(9, 45).some(Boolean) &&
          !bot.inventory.selectedItem &&
          seq === 9 &&
          leases(),
        "ACK_UNKNOWN",
      );
      db.tx(() => {
        check(
          db.one(
            "select count(*) n from transfer_steps where task_id=? and confirmed_ms is not null",
            id,
          ).n === 9,
        );
        db.run(
          "update transfers set deposited=5,phase='COMPLETED' where task_id=?",
          id,
        );
        db.run(
          "update tasks set status='DONE',updated_ms=? where id=?",
          w.now(),
          id,
        );
        db.run("delete from reservations where task_id=?", id);
      });
      console.log("COMPLETED", seq, "server confirmations");
    } catch (err) {
      g.stop("REVIEW");
      db.run("update tasks set status='REVIEW' where id=?", id);
      db.run("update transfers set phase='REVIEW' where task_id=?", id);
      throw err;
    } finally {
      armed = false;
      w.busy = false;
    }
  }
  try {
    await once(bot, "spawn", { signal: AbortSignal.timeout(20000) });
    g.connected = true;
    await delay(3000);
    guard();
    check(!bot.inventory.slots.slice(9, 45).some(Boolean), "BAG");
    const t = w.now();
    await read(src);
    await read(dst);
    db.run(
      "insert into scan_sessions values(?,?,?,?,'COMPLETE',?)",
      randomUUID(),
      c.warehouse.id,
      t,
      w.now(),
      JSON.stringify({ done: ["SRC", "DST"], failed: [] }),
    );
    console.log("SURVEY", c.version);
    if (live) await transfer();
  } finally {
    bot.end();
    db.db.close();
  }
}
main().catch((e) => {
  console.error(/^[A-Z_]+$/.test(e.message) ? e.message : e.name);
  process.exitCode = 1;
});
