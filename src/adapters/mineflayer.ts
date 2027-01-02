import {
  DeathRecovery,
  type CargoInspection,
  type ResumeTicket,
} from "./death.js";
import { Topology } from "./topology.js";
import mineflayer, { type Bot } from "mineflayer";
import { Vec3 } from "vec3";
import data from "minecraft-data";
import { setTimeout as delay } from "node:timers/promises";
import { Survey, nextSurvey } from "./survey.js";
import { check, inside, walk, type Pos } from "../config.js";
import { Navigation } from "./navigation.js";
import { halves } from "../space.js";
import { once } from "node:events";
import { Resident, type Visit } from "./resident.js";
import { World, keys, snap, type Box, type Slots } from "../world.js";
import { type Stack, capacity } from "../items/index.js";
import type { Survival } from "../survival/index.js";
export const readVersions = ["1.20.4", "26.1"];
export const writeVersions: readonly string[] = [];
export function fields(item: any) {
  const f: Record<string, any> = {};
  try {
    if (item.metadata !== 0) f.metadata = item.metadata;
    if (item.nbt) {
      f.nbt = item.nbt;
      const tags = item.nbt.value;
      check(tags && item.nbt.type === "compound");
      if (tags.CustomModelData) f.customModelData = tags.CustomModelData.value;
      if (tags.PublicBukkitValues)
        f.customData = Object.fromEntries(
          Object.entries(tags.PublicBukkitValues.value).map(([k, v]: any) => [
            k,
            v.value,
          ]),
        );
      if (tags.display?.value?.Name)
        f.displayName = tags.display.value.Name.value;
    }
    if (item.components?.length) {
      f.rawComponents = item.components;
      f.components = {};
      for (const c of item.components) {
        const key = String(c.type).replace(/^minecraft:/, "");
        f.components["minecraft:" + key] = c.data;
        if (key === "custom_model_data") f.customModelData = c.data;
        else if (key === "custom_data") f.customData = c.data;
        else if (key === "custom_name") f.displayName = c.data;
        else if (key === "lore") f.lore = c.data;
        else f.unknownComponent = true;
      }
    }
    if (item.removedComponents?.length) f.removed = item.removedComponents;
  } catch {
    f.decodeError = true;
  }
  return f;
}
export function mapped(cap: number, slot: number, hotbar = false) {
  check(
    [27, 54].includes(cap) &&
      Number.isInteger(slot) &&
      slot >= 0 &&
      slot < (hotbar ? 9 : 27),
    "WINDOW_MISMATCH",
  );
  return cap + (hotbar ? 27 : 0) + slot;
}
export interface ClickPort {
  current(): { id: number; slots: Slots; cursor: Stack | null };
  valid(): boolean;
  intent(
    i: number,
    button: number,
    expected: Slots,
    cursor: Stack | null,
  ): void;
  clickWindow(i: number, button: 0 | 1, mode: 0): Promise<void>;
  serverObservation(
    signal: AbortSignal,
  ): Promise<ReturnType<ClickPort["current"]>>;
  confirm(): void;
}
export async function exact(
  port: ClickPort,
  cap: number,
  containerSlot: number,
  transport: number,
  n: number,
  take: boolean,
  signal: AbortSignal,
  restock = false,
) {
  check(!restock || (take && transport === 0));
  const bag = restock ? mapped(cap, 8, true) : mapped(cap, transport),
    src = take ? containerSlot : bag,
    dst = take ? bag : containerSlot;
  check(
    Number.isInteger(containerSlot) &&
      containerSlot >= 0 &&
      containerSlot < cap,
  );
  const initial = structuredClone(port.current()),
    x = initial.slots[src],
    y = initial.slots[dst];
  check(
    initial.slots.length === cap + 36 &&
      initial.id > 0 &&
      !initial.cursor &&
      x?.movable &&
      (!take || !y || restock) &&
      Number.isSafeInteger(n) &&
      n > 0 &&
      n <= x.count &&
      capacity(x, y) >= n &&
      (x.effectivePolicy === "NORMAL" || (!y && n === x.count)),
  );
  const expected = structuredClone(initial);
  const equal = (a: typeof initial) =>
    JSON.stringify(a) === JSON.stringify(expected);
  async function click(
    i: number,
    button: 0 | 1,
    slot: Stack | null,
    cursor: Stack | null,
  ) {
    signal.throwIfAborted();
    check(port.valid() && equal(port.current()), "STALE_PLAN");
    const prior = structuredClone(expected);
    expected.slots[i] = slot;
    expected.cursor = cursor;
    port.intent(i, button, structuredClone(expected.slots), cursor);
    signal.throwIfAborted();
    check(
      port.valid() && JSON.stringify(prior) === JSON.stringify(port.current()),
    );
    const pending = new AbortController();
    try {
      const observation = port.serverObservation(
        AbortSignal.any([signal, pending.signal]),
      );
      await Promise.all([
        observation.then((a) => check(equal(a), "ACK_UNKNOWN")),
        (async () => port.clickWindow(i, button, 0))(),
      ]);
    } finally {
      pending.abort();
    }
    signal.throwIfAborted();
    check(port.valid() && equal(port.current()), "ACK_UNKNOWN");
    port.confirm();
  }
  await click(src, 0, null, x);
  if (n === x.count)
    await click(dst, 0, { ...x, count: n + (y?.count ?? 0) }, null);
  else {
    for (let j = 1; j <= n; j++)
      await click(
        dst,
        1,
        { ...x, count: (y?.count ?? 0) + j },
        { ...x, count: x.count - j },
      );
    await click(src, 0, { ...x, count: x.count - n }, null);
  }
}
// Require a full server window packet. Local prediction and click resolution are insufficient.
export class WindowSession implements ClickPort {
  constructor(
    private bot: Bot,
    private w: World,
    private box: Box,
    private epoch: number,
    private windowId: number,
    private task: string,
    private seq = 0,
  ) {}
  valid() {
    const g = this.w.safety,
      b = this.bot,
      win = b.currentWindow;
    return (
      this.w.c.mode === "live" &&
      process.env.STORAGEBOT_ALLOW_WRITE === "true" &&
      writeVersions.includes(b.version) &&
      g.connected &&
      g.armed &&
      g.epoch === this.epoch &&
      g.latch === "NONE" &&
      this.w.busy &&
      this.w.fresh(this.box) &&
      !!win &&
      win.id === this.windowId &&
      win.inventoryStart === this.box.slots.length &&
      !!this.w.db.one(
        "select 1 from reservations where container_id=? and task_id=? and expires_ms>?",
        this.box.uid,
        this.task,
        this.w.now(),
      )
    );
  }
  convert(x: any, i: number) {
    return x
      ? this.w.stack(
          "minecraft:" + x.name,
          x.count,
          fields(x),
          x.stackSize,
          this.box.uid + ":" + i,
          this.bot.version,
        )
      : null;
  }
  current() {
    const win = this.bot.currentWindow;
    check(win);
    return {
      id: win.id,
      slots: win.slots.map((x, i) => this.convert(x, i)),
      cursor: this.convert(win.selectedItem, -1),
    };
  }
  intent(i: number, button: number, expected: Slots, cursor: Stack | null) {
    check(this.valid());
    this.w.db.run(
      "insert into transfer_steps values(?,?,?,?,null,?,null)",
      this.task,
      ++this.seq,
      "CLICK",
      this.w.now(),
      JSON.stringify({ i, button, before: this.current(), expected, cursor }),
    );
  }
  async clickWindow(i: number, button: 0 | 1, mode: 0) {
    check(this.valid() && i >= 0 && i < this.current().slots.length);
    await this.bot.clickWindow(i, button, mode);
  }
  serverObservation(signal: AbortSignal) {
    return new Promise<ReturnType<ClickPort["current"]>>((resolve, reject) => {
      const client = this.bot._client;
      const cleanup = () => {
        clearTimeout(timer);
        client.off("window_items", observe);
        signal.removeEventListener("abort", abort);
      };
      const abort = () => {
        cleanup();
        reject(Error("ACK_UNKNOWN"));
      };
      const observe = (p: any) => {
        if (p.windowId !== this.windowId) return;
        cleanup();
        try {
          check(
            this.valid() &&
              p.carriedItem !== undefined &&
              p.items.length === this.box.slots.length + 36,
          );
          resolve(structuredClone(this.current()));
        } catch {
          reject(Error("ACK_UNKNOWN"));
        }
      };
      const timer = setTimeout(abort, this.w.c.timing.interactionTimeoutMs);
      signal.addEventListener("abort", abort, { once: true });
      client.on("window_items", observe);
    });
  }
  confirm() {
    check(this.valid());
    this.w.db.run(
      "update transfer_steps set confirmed_ms=?,after_json=? where task_id=? and seq=?",
      this.w.now(),
      JSON.stringify(this.current()),
      this.task,
      this.seq,
    );
  }
}
export const coords = (v: { x: number; y: number; z: number }): Pos => [
  Math.floor(v.x),
  Math.floor(v.y),
  Math.floor(v.z),
];
// Mineflayer emits spawn on health and forcedMove on the teleport reply.
// Neither event alone establishes the initial position for a new connection.
export function loginSync() {
  let spawned = false,
    positioned = false;
  return (event: "spawn" | "forcedMove") => {
    if (event === "spawn") spawned = true;
    else if (positioned) return "correction";
    else positioned = true;
    return spawned && positioned ? "ready" : "waiting";
  };
}

export class Observer {
  session?: Survey;
  private topology?: Topology;
  private nextDiscovery = Infinity;
  self = new Set<string>();
  bot?: Bot;
  stopped = false;
  attempt = 0;
  generation = 0;
  position?: Pos;
  vitalsAt = 0;
  constructor(
    public w: World,
    public life: Survival,
    public env: NodeJS.ProcessEnv,
  ) {}
  start() {
    if (this.stopped || this.bot) return;
    const e = this.env,
      version = e.MC_VERSION!,
      w = this.w,
      g = w.safety;
    check(
      !w.c.sim &&
        readVersions.includes(version) &&
        data(version).version.minecraftVersion === version,
      "MC_VERSION",
    );
    if (
      g.latch !== "NONE" &&
      !(g.latch === "REVIEW" && w.manual && w.manual.expires > w.now())
    ) {
      setTimeout(() => this.start(), 1000).unref();
      return;
    }
    this.topology ??= new Topology(w);
    this.vitalsAt = 0;
    this.life.sampledAt = null;
    const gen = ++this.generation;
    const bot = (this.bot = mineflayer.createBot({
      host: e.MC_HOST!,
      port: Number(e.MC_PORT),
      auth: e.MC_AUTH as "offline" | "microsoft",
      username: e.MC_USERNAME!,
      version,
      profilesFolder: e.MC_PROFILES_DIR ?? "data/profiles",
      respawn: false,
      hideErrors: true,
      logErrors: false,
      onMsaCode(code) {
        if (process.stdout.isTTY) process.stdout.write(code.message + "\n");
      },
    }));
    let fatal = false,
      spawned = false;
    const current = () => !this.stopped && gen === this.generation;
    const death = new DeathRecovery(w, this.life, bot, current, () =>
      this.safe(bot),
    );
    let run = 0;
    const runLoop = (ticket?: ResumeTicket) => {
      const token = ++run,
        live = () => current() && token === run && !death.active;
      this.loop(bot, live, undefined, ticket, () => death.sample(true)).catch(
        () => {
          if (live()) stop();
        },
      );
    };
    const stop = () => {
      bot.clearControlStates();
      if (current()) {
        g.stop("REVIEW");
        bot.end();
      }
    };
    bot.on("kicked", () => {
      fatal = true;
    });
    bot.on("error", () => {
      if (!spawned) fatal = true;
    });
    bot.on("end", () => {
      if (!current()) return;
      if (death.active) death.fail("DISCONNECTED");
      this.generation++;
      this.bot = undefined;
      w.manual = undefined;
      w.busy = false;
      w.resident = undefined;
      this.self.clear();
      this.session?.finish(true);
      this.session = undefined;
      g.disconnect();
      w.db.tx(() => {
        if (w.db.reviewInterrupted(w.now())) g.stop("REVIEW");
      });
      for (const a of w.boxes) a.ok = false;
      w.db.run(
        "update containers set sync_state='STALE',availability='UNLOADED'",
      );
      if (!fatal && this.attempt < 6 && g.latch === "NONE")
        setTimeout(
          () => this.start(),
          [2, 4, 8, 16, 32, 60][this.attempt++] *
            1000 *
            (0.8 + 0.4 * Math.random()),
        ).unref();
      else {
        if (g.latch === "NONE") g.stop("PAUSE");
        this.attempt = 0;
        setTimeout(() => this.start(), 1000).unref();
      }
    });
    bot.on("death", () => {
      if (!current()) return;
      const grant = w.resident?.deathGrant() ?? "",
        resume = !!w.resident?.resumeDeath;
      run++;
      bot.clearControlStates();
      w.manual = undefined;
      w.resident = undefined;
      w.busy = false;
      this.self.clear();
      this.session?.finish(true);
      this.session = undefined;
      death
        .recover(grant, resume, (proof) => this.loop(bot, proof.valid, proof))
        .then((ok) => {
          if (ok && current()) {
            this.nextDiscovery = w.now();
            runLoop(ok.ticket);
          }
        })
        .catch(stop);
    });
    const sync = loginSync();
    const begin = () => {
      g.connected = true;
      runLoop();
    };
    bot.on("forcedMove", () => {
      if (!current()) return;
      const state = sync("forcedMove");
      if (state === "ready") return begin();
      if (
        state === "waiting" ||
        !(g.armed || g.intent || w.resident?.awaitingDeathSurvey)
      )
        return;
      bot.clearControlStates();
      g.stop("PAUSE");
      for (const a of w.boxes) a.ok = false;
    });
    bot.on("health", () => {
      if (current()) {
        if (bot.health < this.life.hp) this.life.hurt = w.now();
        this.life.hp = bot.health;
        this.life.food = bot.food;
        this.life.sampledAt = this.vitalsAt = w.now();
      }
    });
    bot.on("physicsTick", () => {
      if (current() && spawned) {
        this.life.position = this.position = coords(bot.entity.position);
        this.life.oxygen = bot.oxygenLevel;
        this.life.danger =
          bot.oxygenLevel < 20 ||
          bot.health <= 12 ||
          ["lava", "fire", "soul_fire"].includes(
            bot.blockAt(bot.entity.position)?.name ?? "",
          );
        if (this.life.danger) this.life.hurt = w.now();
        if (!death.active) {
          death.sample();
          if (!this.safe(bot)) stop();
        }
      }
    });
    bot.on("chestLidMove", (b, n) => {
      if (current())
        for (const a of w.boxes)
          if (
            [String(a.at), String(a.other)].includes(
              String(coords(b.position)),
            ) &&
            !this.self.has(a.uid)
          )
            w.event(a, n > 0);
    });
    bot.on("blockUpdate", (old, b) => {
      if (
        current() &&
        b &&
        old?.name !== b.name &&
        inside(w.c.warehouse.bounds, coords(b.position)) &&
        [old?.name, b.name].some((k) => k === "chest" || k === "barrel")
      )
        this.nextDiscovery = Math.min(
          this.nextDiscovery,
          w.now() + w.c.timing.playerCooldownMs,
        );
      if (current() && b && old?.stateId !== b.stateId)
        for (const a of w.boxes)
          if (
            [String(a.at), String(a.other)].includes(String(coords(b.position)))
          ) {
            if (
              this.self.has(a.uid) &&
              old?.name === "barrel" &&
              b.name === "barrel" &&
              old.getProperties().facing === b.getProperties().facing
            )
              continue;
            if (
              old &&
              ["barrel", "chest"].includes(old.name) &&
              old.name !== b.name
            )
              this.topology!.removed(a);
            w.event(a, false);
          }
    });
    bot.on("chunkColumnUnload", (p) => {
      if (current())
        for (const a of w.boxes)
          if (
            [a.at, ...(a.other ? [a.other] : [])].some(
              (q) => q[0] >> 4 === p.x >> 4 && q[2] >> 4 === p.z >> 4,
            )
          )
            w.retire(a, false);
    });
    bot.on("spawn", () => {
      if (!current()) return;
      if (death.spawn()) return;
      if (spawned) {
        stop();
        return;
      }
      spawned = true;
      if (sync("spawn") === "ready") begin();
    });
  }
  safe(b: Bot) {
    const w = this.w.c.warehouse,
      p = b.entity.position;
    return (
      b.version === this.env.MC_VERSION &&
      "minecraft:" + String(b.game.dimension).replace(/^minecraft:/, "") ===
        w.dimension &&
      [-0.3, 0.3].every((x) =>
        [-0.3, 0.3].every((z) => walk(w, coords(p.offset(x, 0, z)))),
      )
    );
  }
  async loop(
    bot: Bot,
    current: () => boolean,
    proof?: CargoInspection,
    ticket?: ResumeTicket,
    recordLeg?: () => void,
  ) {
    const w = this.w,
      g = w.safety,
      wh = w.c.warehouse;
    const manualRead = () =>
      (!!proof &&
        current() &&
        w.busy &&
        !g.armed &&
        !g.intent &&
        g.latch === "REVIEW") ||
      (g.latch === "REVIEW" &&
        !!w.manual &&
        w.manual.epoch === g.epoch &&
        w.busy &&
        w.manual.expires > w.now() &&
        !g.armed &&
        !g.intent);
    const guard = (food = false) => {
      if (
        !current() ||
        (g.latch !== "NONE" && !manualRead()) ||
        (this.session && !this.session.current)
      )
        throw Error("SCAN_CANCELLED");
      check(
        current() &&
          this.safe(bot) &&
          (g.latch === "NONE" || manualRead()) &&
          bot.health > 12 &&
          !this.life.danger &&
          (bot.food > 6 || food) &&
          Number.isInteger(bot.food) &&
          bot.food >= 0 &&
          bot.food <= 20 &&
          bot.health <= 20 &&
          w.now() - this.life.hurt >= (w.c.s?.health.stableMs ?? 10000),
        "OUT_OF_BOUNDS",
      );
    };
    const nearby = (a: Box) =>
      Object.values(bot.entities).some(
        (e) =>
          e.type === "player" &&
          e !== bot.entity &&
          [a.at, ...(a.other ? [a.other] : [])].some(
            (q) =>
              e.position.distanceTo(new Vec3(...q).offset(0.5, 0.5, 0.5)) <=
              w.c.policy.nearPlayerRadius + 1,
          ),
      );
    const half = (p: Pos) => {
      if (!inside(wh.bounds, p) || wh.denyAreas.some((d) => inside(d, p)))
        return;
      const b = bot.blockAt(new Vec3(...p));
      if (!b) return;
      const props = b.getProperties();
      return {
        at: p,
        kind: b.name,
        type: String(props.type),
        facing: String(props.facing),
      };
    };
    const floor = (p: Pos) => {
      const v = new Vec3(...p),
        under = bot.blockAt(v.offset(0, -1, 0));
      return (
        under?.boundingBox === "block" &&
        under.shapes.some((s) => s.join() === "0,0,0,1,1,1") &&
        !/magma|cactus|ice|slime|honey|campfire|sand|gravel/.test(under.name) &&
        [0, 1].every((y) => bot.blockAt(v.offset(0, y, 0))?.name === "air")
      );
    };
    const navigation = new Navigation(bot, wh, floor, guard);
    const connection = new AbortController();
    const abort = () => connection.abort();
    bot.once("end", abort);
    connection.signal.addEventListener("abort", () => bot.off("end", abort), {
      once: true,
    });
    const localBlock = (a: Box) =>
      g.blocks.find(
        (b) =>
          b.scope === "CONTAINER" &&
          b.scope_key === a.uid &&
          b.operation === "TRANSFER",
      );
    const isolate = (a: Box, reason: string) => {
      if (!w.manual && !localBlock(a))
        g.record("CONTAINER", a.uid, "TRANSFER", reason, a.cool);
    };
    let probing = "";
    const visit: Visit = async (a, force, action, task = null, expected) => {
      guard();
      if ((proof || !manualRead()) && a.uid !== probing && localBlock(a)) {
        if (a.active && !nearby(a)) w.event(a, false);
        return false;
      }
      let verified = false;
      const unavailable = (state: string) => {
        a.ok = false;
        if (state === "UNLOADED" || state === "UNREACHABLE")
          isolate(a, state === "UNLOADED" ? "UNLOADED" : "PATH_BLOCKED");
        w.db.run(
          "update containers set sync_state='STALE',availability=? where id=?",
          state,
          a.uid,
        );
      };
      if (this.topology!.pending(a)) return false;
      const h = half(a.at);
      const double = a.kind === "double_chest",
        pair = h ? halves(wh, h, half) : [];
      if (
        !h ||
        h.kind !== (double ? "chest" : a.kind) ||
        pair.length !== (double ? 2 : 1) ||
        !wh.discover.some((k) => k === h.kind) ||
        String(pair[0]) !== String(a.at) ||
        (double &&
          JSON.stringify(pair[1]) !==
            w.db.one("select other_half_json from containers where id=?", a.uid)
              .other_half_json)
      ) {
        unavailable(!h || (a.other && !half(a.other)) ? "UNLOADED" : "BLOCKED");
        return false;
      }
      if (nearby(a)) {
        if (!a.active) w.event(a, true);
        isolate(a, "PLAYER_ACTIVE");
        return false;
      }
      if (a.active) {
        w.event(a, false);
        return false;
      }
      if (
        w.now() < a.due ||
        w.now() < a.cool ||
        (!force && w.fresh(a)) ||
        !g.allows(keys(a), "OPEN")
      )
        return false;
      const v = new Vec3(...a.at),
        target = v.offset(0.5, 0.5, 0.5);
      if (
        !(await navigation.approach(target, w.c.timing.movementTimeoutMs, () =>
          nearby(a),
        ))
      ) {
        if (nearby(a)) {
          w.event(a, true);
          isolate(a, "PLAYER_ACTIVE");
        } else unavailable("UNREACHABLE");
        return false;
      }
      guard();
      if (
        nearby(a) ||
        bot.currentWindow ||
        bot.heldItem ||
        bot.inventory.slots[45] ||
        bot.inventory.selectedItem
      )
        return false;
      const block = bot.blockAt(v);
      if (
        !block ||
        block.name !== h.kind ||
        JSON.stringify(halves(wh, half(a.at)!, half)) !== JSON.stringify(pair)
      ) {
        unavailable("BLOCKED");
        return false;
      }
      await bot.lookAt(target, true);
      guard();
      if (nearby(a)) {
        w.event(a, true);
        return false;
      }
      if (!bot.blockAtCursor(4)?.position.equals(v)) {
        unavailable("UNREACHABLE");
        return false;
      }
      const seq = a.dirty;
      this.self.add(a.uid);
      const [win, [packet]] = await Promise.race([
        Promise.all([
          bot.openContainer(block),
          once(bot._client, "window_items", {
            signal: AbortSignal.any([
              connection.signal,
              AbortSignal.timeout(w.c.timing.interactionTimeoutMs),
            ]),
          }),
        ]),
        delay(w.c.timing.interactionTimeoutMs).then(() => {
          throw Error("OPEN_TIMEOUT");
        }),
      ]);
      guard();
      check(
        packet.windowId === win.id &&
          packet.items.length === a.slots.length + 36 &&
          (bot.version !== "26.1" || packet.carriedItem !== undefined) &&
          Object.is(bot.currentWindow, win) &&
          win.inventoryStart === a.slots.length &&
          win.type ===
            (double ? "minecraft:generic_9x6" : "minecraft:generic_9x3") &&
          !win.selectedItem,
        "WINDOW_MISMATCH",
      );
      a.physical = win.slots
        .slice(0, win.inventoryStart)
        .map((x, i) =>
          x
            ? w.stack(
                "minecraft:" + x.name,
                x.count,
                fields(x),
                x.stackSize,
                a.uid + ":" + i,
                bot.version,
              )
            : null,
        );
      if (!nearby(a))
        verified = w.scan(
          a,
          seq,
          task && JSON.stringify(snap(a.physical)) === JSON.stringify(expected)
            ? task
            : null,
        );
      else w.event(a, true);
      try {
        if (verified && action) await action();
        guard();
        check(
          !win.selectedItem && Object.is(bot.currentWindow, win),
          "WINDOW_MISMATCH",
        );
      } finally {
        if (
          current() &&
          Object.is(bot.currentWindow, win) &&
          !win.selectedItem &&
          !w.db.one(
            "select 1 from survival_actions where state in ('INTENT','REVIEW') and json_extract(before_json,'$.pending') is not null",
          ) &&
          (manualRead() ||
            !action ||
            !w.db.one(
              "select 1 from transfer_steps s join transfers t on t.task_id=s.task_id where s.confirmed_ms is null and t.phase not in ('COMPLETED','CANCELLED')",
            ))
        ) {
          win.close();
          await delay(500);
        }
        if (current()) this.self.delete(a.uid);
      }

      guard();
      return verified;
    };
    const resident = new Resident(w, bot, this.env, {
      life: this.life,
      ticket,
      recordLeg,
      visit,
      cost: (a) =>
        navigation.route(new Vec3(...a.at).offset(0.5, 0.5, 0.5)).length ||
        Infinity,
      nearby,
      guard,
      current,
      signal: connection.signal,
      topology: (a) => {
        const h = half(a.at);
        return (
          !this.topology!.pending(a) &&
          !!h &&
          h.kind === (a.kind === "double_chest" ? "chest" : a.kind) &&
          JSON.stringify(halves(wh, h, half)) ===
            JSON.stringify(a.other ? [a.at, a.other] : [a.at])
        );
      },
    });
    if (proof) {
      try {
        await resident.bind();
        guard();
        await resident.inspectCargo(proof);
      } finally {
        connection.abort();
        if (current()) bot.clearControlStates();
      }
      return;
    }
    w.resident = resident;
    await resident.bind();
    if (!current()) return;
    const connectedAt = w.now();
    let nextFull = 0;
    await delay(1500);
    while (current()) {
      if (w.manual && w.manual.expires <= w.now()) w.manual = undefined;
      if (g.latch === "REVIEW" && w.manual && this.vitalsAt) {
        await resident.settle();
        await delay(500);
        continue;
      }
      if (g.latch !== "NONE") {
        await delay(500);
        continue;
      }
      if (
        !this.vitalsAt ||
        bot.health <= 12 ||
        this.life.danger ||
        !Number.isInteger(bot.food) ||
        bot.food < 0 ||
        bot.food > 20 ||
        bot.health > 20 ||
        w.now() - this.life.hurt < (w.c.s?.health.stableMs ?? 10000)
      ) {
        await delay(500);
        continue;
      }
      if (resident.needsFood) await resident.step();
      if (bot.food <= 6 && !this.life.reserve && w.c.s)
        this.life.block = "FOOD_REQUIRED";
      if (
        !current() ||
        g.latch !== "NONE" ||
        bot.food <= 6 ||
        (resident.needsFood && (this.life.reserve || w.bag))
      ) {
        await delay(500);
        continue;
      }
      guard();
      const due = g.blocks
        .filter(
          (r) =>
            r.scope === "CONTAINER" &&
            r.operation === "TRANSFER" &&
            r.policy === "AUTO" &&
            r.due_ms !== null &&
            r.due_ms <= w.now(),
        )
        .sort((a, b) => a.due_ms - b.due_ms);
      const available = due.filter((r) =>
        w.boxes.some((a) => a.uid === r.scope_key && w.now() >= a.cool),
      );
      // A nearby player can block the entire aisle. Spend the limited read
      // budget on both ends of an unfinished transfer before unrelated boxes.
      const cargo = available.length
        ? w.db.one(
            "select src,dst from transfers where phase in ('WITHDRAWING','IN_TRANSIT','DEPOSITING','RECOVERING')",
          )
        : undefined;
      const probe =
        available.find(
          (r) =>
            r.id === w.probeRequest?.id && r.epoch === w.probeRequest?.epoch,
        ) ??
        available.find(
          (r) =>
            cargo && (r.scope_key === cargo.src || r.scope_key === cargo.dst),
        ) ??
        available[0];
      if (probe && !bot.currentWindow && !w.busy && !g.busy) {
        const a = w.box(probe.scope_key);
        let failure: unknown;
        try {
          probing = a.uid;
          await g.probe(probe.id, probe.epoch, async () => {
            try {
              if (nearby(a) || !g.allows(keys(a), "READ")) return false;
              return (await visit(a, true)) && w.fresh(a) && !nearby(a);
            } catch (err) {
              failure = err;
              return false;
            }
          });
          if (w.probeRequest?.id === probe.id) w.probeRequest = undefined;
        } catch (err) {
          if (!(err instanceof Error && err.message === "STALE_PLAN"))
            throw err;
        } finally {
          probing = "";
        }
        if (!current()) return;
        if (failure && g.latch === "NONE") throw failure;
        if (g.latch !== "NONE") continue;
      }
      if (this.topology!.inspect(half)) this.nextDiscovery = w.now();
      if (g.latch !== "NONE") continue;
      if (resident.priority()) {
        await resident.step();
        await delay(500);
        continue;
      }
      const session = (this.session = nextSurvey(
        w,
        w.now() >= Math.min(nextFull, this.nextDiscovery),
      ));
      let finished = false;
      try {
        if (session && !session.uid) {
          this.nextDiscovery = Infinity;
          nextFull = w.now() + w.c.timing.fullScanMs;
          await session.discover(half, current);
          guard();
        }
        const list = w.boxes.filter(
          (a) => !session?.uid || session.uid === a.uid,
        );
        for (const a of list) {
          guard();
          let verified = false;
          try {
            const pollingOutput =
              a.role === "OUTPUT" &&
              w.now() - a.last >= w.c.timing.inputPollMs &&
              !!w.db.one(
                "select 1 from output_claims where container_id=? and released_ms is null",
                a.uid,
              );
            verified = await visit(a, !!session || pollingOutput);
          } finally {
            if (current() && session?.current) session.record(a, verified);
          }
        }
        finished = true;
        if (current() && w.now() - connectedAt >= 60000) this.attempt = 0;
      } catch (err) {
        if (!(err instanceof Error && err.message === "SCAN_CANCELLED"))
          throw err;
        bot.clearControlStates();
        if (
          current() &&
          bot.currentWindow &&
          this.self.size &&
          !bot.currentWindow.selectedItem
        )
          await bot.closeWindow(bot.currentWindow);
      } finally {
        if (current()) {
          this.self.clear();
          session?.finish(!finished);
          this.session = undefined;
        }
      }
      if (current() && g.latch === "NONE") {
        if (session && !session.uid && finished) {
          resident.survey(session.id);
          if (
            resident.eligible &&
            w.db.one(
              "select 1 from scan_sessions where id=? and state='PARTIAL'",
              session.id,
            )
          )
            nextFull = Math.min(
              nextFull,
              w.now() + Math.max(60000, w.c.timing.playerCooldownMs),
            );
        }
        await resident.step();
      }
      await delay(1500);
    }
  }
  close() {
    this.stopped = true;
    this.w.resident = undefined;
    this.session?.finish(true);
    this.session = undefined;
    this.bot?.clearControlStates();
    this.bot?.end();
  }
}
