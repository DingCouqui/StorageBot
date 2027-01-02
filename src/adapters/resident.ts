import type { CargoInspection, ResumeTicket } from "./death.js";
import { setTimeout as delay } from "node:timers/promises";
import type { Survival } from "../survival/index.js";
import { Delivery, type Shipment } from "./delivery.js";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { Bot } from "mineflayer";
import { check, digest } from "../config.js";
import {
  keys,
  same,
  snap,
  stock,
  type Box,
  type Move,
  type World,
} from "../world.js";
import { capacity, type Stack } from "../items/index.js";
import { fields } from "./mineflayer.js";
import { confirmedPaperLeg } from "./paper-click.js";
import { testEndpoint } from "./paper-endpoint.js";

export type Visit = (
  a: Box,
  force: boolean,
  action?: () => Promise<void>,
  task?: string | null,
  expected?: ReturnType<typeof snap>,
) => Promise<boolean>;
type Port = {
  ticket?: ResumeTicket;
  recordLeg?: () => void;
  life: Survival;
  cost: (a: Box) => number;
  visit: Visit;
  current: () => boolean;
  guard: (food?: boolean) => void;
  nearby: (a: Box) => boolean;
  topology: (a: Box) => boolean;
  signal: AbortSignal;
};
type Payload = {
  shipment?: Shipment;
  driver: string;
  binding: string;
  ruleRevision: number;
  sourceGeneration: number;
  destinationGeneration: number;
  cargo: Stack;
  reserve?: Stack | null;
  recoveredSlot?: number;
};
type Baseline = {
  src: ReturnType<typeof snap>;
  dst: ReturnType<typeof snap>;
  bag: null;
  ruleRevision: number;
};
type Row = {
  task_id: string;
  src: string;
  dst: string;
  src_slot: number;
  dst_slot: number;
  planned: number;
  taken: number;
  deposited: number;
  variant_id: string;
  phase: string;
  payload_json: string;
  before_json: string;
  config_version: string;
  error_code: string | null;
};
const driver = "resident-paper-2641-v1";
const equal = (a: unknown, b: unknown) =>
  JSON.stringify(a) === JSON.stringify(b);
const one = (x: Stack | null, reserve: Stack | null = null, slot = 0) => {
  check(Number.isInteger(slot) && slot >= 0 && slot < 27, "CARGO_MISMATCH");
  const items = Array(36).fill(null);
  items[slot] = x;
  items[35] = reserve;
  return items;
};
const pendingSQL =
  "select t.*,j.payload_json,j.config_version,j.error_code from transfers t join tasks j on j.id=t.task_id where t.phase not in ('COMPLETED','CANCELLED')";
export class Resident {
  private delivery: Delivery;
  private shipment?: Shipment;
  cost(a: Box) {
    return this.port.cost(a);
  }
  private identity = "";
  private qualified = false;
  private epoch = -1;
  private verifiedCargo = "";
  private transport = 0;
  private retryAt = 0;
  private lease?: ReturnType<typeof setInterval>;
  constructor(
    readonly w: World,
    private bot: Bot,
    private env: NodeJS.ProcessEnv,
    private port: Port,
  ) {
    this.delivery = new Delivery(w);
    port.signal.addEventListener("abort", () => this.releaseTimer(), {
      once: true,
    });
  }
  get db() {
    return this.w.db;
  }
  get windowOpen() {
    return !!this.bot.currentWindow || !!this.bot.inventory.selectedItem;
  }
  get g() {
    return this.w.safety;
  }
  get eligible() {
    return (
      this.w.c.mode === "live" &&
      this.env.STORAGEBOT_ALLOW_WRITE === "true" &&
      !!this.identity &&
      this.port.current() &&
      this.g.connected
    );
  }
  async bind() {
    const restored = this.db.resumeIdentity;
    this.db.resumeIdentity = "";
    const e = this.env;
    if (
      this.w.c.mode !== "live" ||
      e.MC_HOST !== "127.0.0.1" ||
      Number(e.MC_PORT) !== 25568 ||
      e.MC_VERSION !== "26.1" ||
      e.MC_AUTH !== "offline" ||
      ["paper-test-2641", "paper-pair-2641", "paper-sort-2641"].some(
        (name) =>
          resolve(this.w.c.db).toLowerCase() ===
          resolve("data/" + name + ".sqlite").toLowerCase(),
      ) ||
      this.w.c.warehouse.serverKey !== "paper-26.4.1-local-25565"
    )
      return;
    try {
      const endpoint = await testEndpoint();
      if (
        !this.port.current() ||
        endpoint.host !== e.MC_HOST ||
        endpoint.port !== Number(e.MC_PORT) ||
        this.bot.version !== endpoint.version ||
        endpoint.username !== this.bot.username ||
        !this.bot.player?.uuid
      )
        return;
      this.identity = digest([
        driver,
        this.w.c.binding,
        this.w.c.version,
        this.w.revision,
        this.bot.player.uuid,
      ]);
      if (this.g.sessionIdentity !== this.identity) this.g.intent = false;
      if (
        this.eligible &&
        restored === this.identity &&
        this.g.latch === "NONE" &&
        this.w.c.r.authorization === "PERSISTENT" &&
        !this.db.one(pendingSQL) &&
        !this.db.one("select 1 from reservations")
      ) {
        this.g.sessionIdentity = this.identity;
        this.g.intent = true;
      }
    } catch {
      if (this.port.current()) this.g.intent = false;
    }
  }
  private row() {
    const rows = this.db.rows(pendingSQL);
    check(rows.length <= 1, "MULTIPLE_TRANSFERS");
    return rows[0] as Row | undefined;
  }
  private stack(item: Bot["heldItem"], salt: string) {
    return item
      ? this.w.stack(
          "minecraft:" + item.name,
          item.count,
          fields(item),
          item.stackSize,
          salt,
          this.bot.version,
        )
      : null;
  }
  private inspect = (a: Box) => {
    const win = this.bot.currentWindow;
    check(
      win &&
        win.inventoryStart === a.slots.length &&
        win.slots.length === a.slots.length + 36,
      "WINDOW_MISMATCH",
    );
    return {
      id: win.id,
      slots: win.slots.map((x, i) => this.stack(x, a.uid + ":" + i)),
      cursor: this.stack(win.selectedItem, "cursor"),
    };
  };
  private inventory(x: Stack | null, reserve = this.life.reserve) {
    const bot = this.bot;
    return (
      !bot.inventory.selectedItem &&
      !bot.inventory.slots[45] &&
      !bot.heldItem &&
      same(
        bot.inventory.slots
          .slice(9, 45)
          .map((s, i) => this.stack(s, "inv:" + i)),
        one(x, reserve, this.transport),
      )
    );
  }
  private openInventory(a: Box, x: Stack | null, reserve = this.life.reserve) {
    const view = this.inspect(a);
    check(
      !view.cursor &&
        same(
          view.slots.slice(a.slots.length),
          one(x, reserve, this.transport),
        ) &&
        same(view.slots.slice(0, a.slots.length), a.slots),
      "CARGO_MISMATCH",
    );
  }
  survey(id: string) {
    if (!this.eligible) return;
    const complete = !!this.db.one(
      "select 1 from scan_sessions where id=? and state='COMPLETE' and json_extract(coverage_json,'$.scope')='all'",
      id,
    );
    // Only a previously qualified connection may continue outside isolated containers.
    if (!complete && this.qualified) {
      const coverage = JSON.parse(
        this.db.one("select coverage_json from scan_sessions where id=?", id)
          .coverage_json,
      );
      const missing = [...coverage.failed, ...coverage.unloaded];
      if (
        missing.length &&
        !coverage.unresolved.length &&
        missing.every((label) =>
          this.g.blocks.some(
            (b) =>
              b.scope === "CONTAINER" &&
              b.scope_key === this.w.boxes.find((d) => d.id === label)?.uid &&
              b.operation === "TRANSFER",
          ),
        )
      )
        return;
    }
    this.qualified = complete;
    // A death ticket is local to one connection and its first full survey.
    const ticket = this.port.ticket;
    if (ticket) {
      this.port.ticket = undefined;
      const pending = this.row();
      if (
        complete &&
        ticket.grant === this.identity &&
        ticket.epoch === this.g.epoch &&
        !this.g.blocks.length &&
        !this.g.intent &&
        !this.g.armed &&
        this.bot.food === 20 &&
        this.bot.health >= 18 &&
        ticket.task === pending?.task_id
      ) {
        if (pending && pending.phase === "IN_TRANSIT") {
          const p: Payload = JSON.parse(pending.payload_json);
          check(
            p.recoveredSlot !== undefined && p.binding === this.identity,
            "BINDING",
          );
          this.transport = p.recoveredSlot;
          this.verifiedCargo = pending.task_id;
        }
        if (this.ready()) this.arm();
      }
    }
    if (!this.qualified) this.g.armed = false;
    if (this.qualified && this.g.intent && !this.g.armed && this.ready())
      this.arm();
  }
  private safe(food = false) {
    this.port.guard(food && !!this.w.c.s);
    check(
      this.eligible &&
        ((food && !!this.w.c.s) ||
          (this.bot.health >= 18 && this.bot.food === 20)) &&
        this.bot.player?.uuid &&
        this.identity ===
          digest([
            driver,
            this.w.c.binding,
            this.w.c.version,
            this.w.revision,
            this.bot.player.uuid,
          ]) &&
        this.w.revision === this.db.meta.ruleRevision &&
        this.db.meta.configVersion === this.w.c.version &&
        !this.g.blocks.some((r) => r.scope === "GLOBAL"),
      "NOT_READY",
    );
  }
  private readyForResume() {
    try {
      if (
        !this.qualified ||
        this.db.one(
          "select 1 from survival_actions where state in ('INTENT','REVIEW') union select 1 from death_cases where phase not in ('CLOSED','VERIFIED')",
        ) ||
        this.bot.currentWindow ||
        !this.eligible ||
        this.g.latch !== "NONE"
      )
        return false;
      this.safe(true);
      const pending = this.row();
      return (
        (!pending
          ? !this.db.one("select 1 from reservations") && this.inventory(null)
          : pending.phase === "IN_TRANSIT" &&
            this.verifiedCargo === pending.task_id &&
            this.inventory(this.w.bag) &&
            !!this.w.bag) &&
        this.w.boxes.every(
          (a) =>
            a.role === "READ_ONLY" ||
            (this.w.fresh(a) && !this.port.nearby(a) && this.port.topology(a)),
        ) &&
        this.w.c.warehouse.containers.every(
          (d) =>
            ["IGNORED", "READ_ONLY"].includes(d.role) ||
            this.w.boxes.some((a) => a.id === d.id),
        )
      );
    } catch {
      return false;
    }
  }
  ready() {
    return !this.w.busy && this.readyForResume();
  }
  get awaitingDeathSurvey() {
    return !!this.port.ticket;
  }
  resumeDeath = false;
  arm(resumeDeath = false) {
    check(this.ready(), "NOT_READY");
    this.resumeDeath =
      resumeDeath && !!this.w.c.s?.death.resumeAfterVerifiedDeath;
    this.grant();
  }
  private grant() {
    this.retryAt = 0;
    this.g.sessionIdentity = this.identity;
    this.foodEpoch = -1;
    this.g.armed = this.g.intent = true;
    this.epoch = this.g.epoch;
  }
  deathGrant() {
    return this.eligible &&
      this.qualified &&
      this.g.armed &&
      this.g.latch === "NONE" &&
      this.epoch === this.g.epoch &&
      this.g.sessionIdentity === this.identity &&
      !this.g.blocks.some((r) => r.scope === "GLOBAL")
      ? this.identity
      : "";
  }
  get needsFood() {
    return (
      !!this.w.c.s &&
      this.qualified &&
      (this.g.armed || this.foodEpoch === this.g.epoch) &&
      this.bot.food < 20
    );
  }
  priority() {
    return (
      this.eligible &&
      this.qualified &&
      !!this.db.one(pendingSQL) &&
      this.g.armed &&
      this.w.now() >= this.retryAt
    );
  }
  private authorized() {
    this.safe();
    check(
      this.qualified &&
        this.g.armed &&
        this.epoch === this.g.epoch &&
        this.g.sessionIdentity === this.identity,
      "REVOKED",
    );
  }
  private releaseTimer() {
    clearInterval(this.lease);
    this.lease = undefined;
  }
  private renew(task: string, a: Box, b: Box) {
    const count = a === b ? 1 : 2;
    const renew = () => {
      check(
        this.db.run(
          "update reservations set expires_ms=? where task_id=? and container_id in (?,?)",
          this.w.now() + this.w.c.timing.reservationMs,
          task,
          a.uid,
          b.uid,
        ).changes === count,
        "LEASE",
      );
    };
    this.releaseTimer();
    renew();
    this.lease = setInterval(
      () => {
        if (
          !this.port.current() ||
          !this.g.connected ||
          this.g.latch !== "NONE"
        )
          return this.releaseTimer();
        try {
          check(this.leased(task, a, b), "LEASE");
          renew();
        } catch {
          this.releaseTimer();
          this.g.armed = this.g.intent = false;
        }
      },
      Math.max(
        1,
        Math.min(20000, Math.floor(this.w.c.timing.reservationMs / 3)),
      ),
    );
    this.lease.unref();
  }
  private leased(task: string, a: Box, b: Box) {
    return (
      this.db.rows(
        "select container_id from reservations where task_id=? and container_id in (?,?) and expires_ms>?",
        task,
        a.uid,
        b.uid,
        this.w.now(),
      ).length === (a === b ? 1 : 2)
    );
  }
  private permitted(a: Box, i: number, x: Stack, op: "WITHDRAW" | "DEPOSIT") {
    const d = this.w.c.warehouse.containers.find((d) => d.id === a.id);
    return (
      !!d &&
      d.role === a.role &&
      d.kind === a.kind &&
      [String(a.at), String(a.other)].includes(String(d.at)) &&
      this.w.fresh(a) &&
      this.port.topology(a) &&
      !this.port.nearby(a) &&
      this.g.allows(keys(a, i, x), op) &&
      (!this.w.held(a, i) ||
        (!!this.shipment && ["STORAGE", "MIXED"].includes(a.role))) &&
      !this.db.one(
        "select 1 from container_capabilities where container_id=? and operation in ('OPEN','READ',?) and state in ('UNSUPPORTED','DENIED','TEMPORARILY_BLOCKED')",
        a.uid,
        op,
      )
    );
  }
  private async leg(
    task: string,
    a: Box,
    b: Box,
    i: number,
    j: number,
    x: Stack,
    take: boolean,
    seq: number,
    returning = false,
  ) {
    const target = take || returning ? a : b,
      win = this.bot.currentWindow;
    const av = a.version,
      bv = b.version,
      da = a.dirty,
      db = b.dirty;
    const valid = () => {
      this.authorized();
      return (
        (!this.shipment ||
          (this.delivery.matches(
            this.shipment,
            task,
            a,
            b,
            i,
            j,
            x.variantId,
            x.count,
          ) &&
            (returning || this.delivery.permitted(this.shipment.order)))) &&
        !!win &&
        this.bot.currentWindow === win &&
        this.leased(task, a, b) &&
        this.permitted(a, i, x, "WITHDRAW") &&
        (returning
          ? this.permitted(a, i, x, "DEPOSIT") && !this.port.nearby(b)
          : this.permitted(b, j, x, "DEPOSIT")) &&
        a.version === av &&
        b.version === bv &&
        da === a.dirty &&
        db === b.dirty &&
        this.bot.entity.position
          .offset(0, 1.62, 0)
          .distanceTo(
            this.bot.blockAtCursor(4)?.position.offset(0.5, 0.5, 0.5) ??
              this.bot.entity.position,
          ) < 4.5 &&
        String(this.bot.blockAtCursor(4)?.position.toArray()) ===
          String(target.at)
      );
    };
    check(valid(), "STALE_PLAN");
    this.openInventory(target, take ? null : x);
    await confirmedPaperLeg({
      bot: this.bot,
      w: this.w,
      db: this.db,
      task,
      seq,
      a: target,
      take,
      returning,
      transport: this.transport,
      index: take || returning ? i : j,
      count: x.count,
      signal: this.port.signal,
      inspect: this.inspect,
      valid,
    });
    check(valid() && !win!.selectedItem, "ACK_UNKNOWN");
    const view = this.inspect(target);
    check(
      same(
        view.slots.slice(target.slots.length),
        one(take ? x : null, this.life.reserve, this.transport),
      ),
      "CARGO_MISMATCH",
    );
    this.port.recordLeg?.();
  }

  private async begin(m: Move) {
    const { a, b, i, j, v, n, av, bv } = m,
      w = this.w,
      s = this.db;
    const source = a.slots[i];
    if (
      !source ||
      source.recognition !== "VANILLA" ||
      source.effectivePolicy !== "NORMAL" ||
      !source.movable ||
      source.variantId !== v ||
      source.ruleRevision !== w.revision ||
      n <= 0 ||
      n > source.count ||
      capacity(source, b.slots[j]) < n
    )
      return;
    const x = { ...source, count: n };
    this.authorized();
    check(this.inventory(null), "CARGO_MISMATCH");
    if (
      !this.permitted(a, i, x, "WITHDRAW") ||
      !this.permitted(b, j, x, "DEPOSIT")
    )
      return;
    if (
      a !== b &&
      (!(await this.port.visit(b, true, async () =>
        this.openInventory(b, null),
      )) ||
        b.version !== bv)
    )
      return;
    await this.port.visit(a, true, async () => {
      this.authorized();
      this.openInventory(a, null);
      if (
        a.version !== av ||
        b.version !== bv ||
        !this.permitted(a, i, x, "WITHDRAW") ||
        !this.permitted(b, j, x, "DEPOSIT")
      )
        return;
      const candidate = this.shipment
        ? this.delivery.plan(this.shipment.order)
        : undefined;
      if (
        this.shipment &&
        candidate?.shipment.allocation !== this.shipment.allocation
      )
        return;
      const current = this.shipment ? candidate?.move : w.plan(a === b);
      if (
        !current ||
        current.a !== a ||
        current.b !== b ||
        current.i !== i ||
        current.j !== j ||
        current.n !== n ||
        current.v !== v
      )
        return;
      const task = randomUUID(),
        t = w.now();
      const payload: Payload = {
        shipment: this.shipment,
        driver,
        binding: this.identity,
        ruleRevision: w.revision,
        sourceGeneration: a.generation,
        destinationGeneration: b.generation,
        cargo: x,
        reserve: this.life.reserve,
      };
      const before: Baseline = {
        src: snap(a.slots),
        dst: snap(b.slots),
        bag: null,
        ruleRevision: w.revision,
      };
      s.tx(() => {
        check(!s.one("select 1 from reservations") && !this.row(), "LEASE");
        for (const box of new Set([a, b]))
          check(
            s.one(
              "select 1 from containers where id=? and generation=? and version=? and dirty_seq=? and retired_ms is null",
              box.uid,
              box.generation,
              box.version,
              box.dirty,
            ),
            "STALE_PLAN",
          );
        s.run(
          "insert into tasks(id,warehouse_id,kind,priority,dedupe_key,config_version,status,payload_json,due_ms,created_ms,updated_ms) values(?,?,'TRANSFER',1,?,?,'RUNNING',?,?,?,?)",
          task,
          w.c.warehouse.id,
          digest([driver, w.c.version, w.revision, a.uid, i, av, b.uid, j, bv]),
          w.c.version,
          JSON.stringify(payload),
          t,
          t,
          t,
        );
        s.run(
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
        if (this.shipment) this.delivery.attach(this.shipment, task);
        for (const uid of [...new Set([a.uid, b.uid])].sort())
          s.run(
            "insert into reservations values(?,?,?)",
            uid,
            task,
            t + w.c.timing.reservationMs,
          );
      });
      this.renew(task, a, b);
      await this.leg(task, a, b, i, j, x, true, 0);
    });
  }
  private finish(r: Row, done: boolean, box?: Box, x?: Stack) {
    const s = this.db,
      task = r.task_id;
    this.releaseTimer();
    s.tx(() => {
      if (
        done &&
        box &&
        x &&
        box.role === "STORAGE" &&
        !box.category &&
        x.category
      ) {
        check(
          s.run(
            "update containers set category_id=? where id=? and category_id is null and generation=? and retired_ms is null",
            x.category,
            box.uid,
            box.generation,
          ).changes === 1,
          "BINDING",
        );
      }
      if (done)
        check(
          s.run(
            "update transfers set deposited=planned,phase='COMPLETED' where task_id=? and taken=planned and deposited=0",
            task,
          ).changes === 1,
          "ACCOUNTING",
        );
      else
        s.run("update transfers set phase='CANCELLED' where task_id=?", task);
      s.run(
        "update tasks set status=?,updated_ms=?,error_code=null,recovery_state=null where id=?",
        done ? "DONE" : "CANCELLED",
        this.w.now(),
        task,
      );
      if (this.shipment)
        this.delivery.finish(this.shipment, task, done, r.taken > 0);
      s.run("delete from reservations where task_id=?", task);
    });
    if (done && box?.role === "STORAGE" && !box.category && x?.category)
      box.category = x.category;
    this.w.bag = null;
    this.verifiedCargo = "";
    this.transport = 0;
  }
  // A different destination is reserved only after an independent read with the cargo still in hand.
  private async redirect(r: Row, p: Payload, base: Baseline, a: Box, b: Box) {
    if (a === b) return false;
    const w = this.w,
      x = p.cargo,
      s = this.db,
      task = r.task_id;
    const zone = w.c.warehouse.rules.find((d) => d.id === x.category)?.zone;
    const candidates = w.boxes.filter(
      (c) =>
        c !== a &&
        c !== b &&
        w.fresh(c) &&
        !this.port.nearby(c) &&
        (x.category
          ? (c.role === "STORAGE" &&
              c.zone === zone &&
              (c.category === x.category ||
                (!c.category && !c.slots.some(Boolean)))) ||
            (a.role !== "OVERFLOW" &&
              w.c.policy.useOverflow &&
              c.role === "OVERFLOW")
          : c.role === "EXCEPTION"),
    );
    const cost = (d: Box) =>
      d.role === "OVERFLOW"
        ? 4
        : !d.category
          ? 3
          : d.slots.some((y) => y?.variantId === x.variantId)
            ? 1
            : 2;
    candidates.sort((u, v) => cost(u) - cost(v) || u.id.localeCompare(v.id));
    const slot = (c: Box) =>
      c.slots.findIndex(
        (d, i) =>
          capacity(x, d) >= x.count && this.permitted(c, i, x, "DEPOSIT"),
      );
    const c = candidates.find((d) => slot(d) >= 0);
    if (
      !c ||
      !(await this.port.visit(c, true, async () => this.openInventory(c, x)))
    )
      return false;
    this.authorized();
    const j = slot(c);
    if (
      j < 0 ||
      !this.inventory(x) ||
      (c.role === "STORAGE" && !c.category && c.slots.some(Boolean))
    )
      return false;
    s.tx(() => {
      check(
        s.run(
          "delete from reservations where task_id=? and container_id=?",
          task,
          b.uid,
        ).changes === 1,
        "LEASE",
      );
      s.run(
        "insert into reservations values(?,?,?)",
        c.uid,
        task,
        w.now() + w.c.timing.reservationMs,
      );
      check(
        s.run(
          "update transfers set dst=?,dst_slot=?,dst_version=?,before_json=? where task_id=? and dst=? and phase='IN_TRANSIT'",
          c.uid,
          j,
          c.version,
          JSON.stringify({
            ...base,
            previousTarget: { uid: b.uid, slot: r.dst_slot, slots: base.dst },
            dst: snap(c.slots),
          }),
          task,
          b.uid,
        ).changes === 1,
        "STALE_PLAN",
      );
      s.run(
        "update tasks set payload_json=?,updated_ms=?,error_code=null where id=?",
        JSON.stringify({ ...p, destinationGeneration: c.generation }),
        w.now(),
        task,
      );
    });
    this.renew(task, a, c);
    return true;
  }
  async settle() {
    const w = this.w,
      s = this.db,
      g = this.g,
      request = w.manual;
    if (!request || w.busy) return;
    w.busy = true;
    try {
      this.port.guard();
      const r = this.row();
      check(
        this.identity &&
          this.port.current() &&
          g.connected &&
          g.latch === "REVIEW" &&
          r &&
          r.task_id === request.task &&
          r.phase === "REVIEW" &&
          r.config_version === w.c.version &&
          !this.windowOpen &&
          this.inventory(null),
        "NOT_READY",
      );
      const p: Payload = JSON.parse(r.payload_json),
        a = w.box(r.src),
        b = w.box(r.dst);
      check(
        p.driver === driver &&
          p.binding === this.identity &&
          p.sourceGeneration === a.generation &&
          p.destinationGeneration === b.generation &&
          p.ruleRevision === w.revision,
        "BINDING",
      );
      const boxes = [...new Set([a, b])];
      const baseline = new Map<string, string>();
      for (let pass = 0; pass < 2; pass++)
        for (const box of boxes) {
          check(
            await this.port.visit(box, true, async () =>
              this.openInventory(box, null),
            ),
            "READ_FAILED",
          );
          const state = JSON.stringify([
            box.dirty,
            box.version,
            snap(box.slots),
          ]);
          if (pass) check(baseline.get(box.uid) === state, "CHANGED");
          else baseline.set(box.uid, state);
        }
      this.port.guard();
      check(
        w.manual === request &&
          this.inventory(null) &&
          boxes.every(
            (d) => w.fresh(d) && this.port.topology(d) && !this.port.nearby(d),
          ),
        "CHANGED",
      );
      if (request.reason === "RESTORED_SOURCE")
        check(
          equal(snap(a.slots), JSON.parse(r.before_json).src),
          "SOURCE_CHANGED",
        );
      s.tx(() => {
        if (p.shipment) this.delivery.manual(p.shipment);
        const resolution = {
          reason: request.reason,
          at: w.now(),
          src: snap(a.slots),
          dst: snap(b.slots),
          priorError: r.error_code,
        };
        check(
          s.run(
            "update tasks set status='FAILED',error_code='MANUAL_SETTLEMENT',payload_json=?,updated_ms=?,recovery_state=null where id=? and status='REVIEW'",
            JSON.stringify({ ...p, resolution }),
            w.now(),
            r.task_id,
          ).changes === 1,
        );
        check(
          s.run(
            "update transfers set phase='CANCELLED' where task_id=? and phase='REVIEW'",
            r.task_id,
          ).changes === 1,
        );
        s.run("delete from reservations where task_id=?", r.task_id);
        g.stop("PAUSE");
      });
      this.qualified = false;
      w.bag = null;
      this.verifiedCargo = "";
    } catch (err) {
      if (this.port.current()) {
        const reason =
          err instanceof Error &&
          [
            "NOT_READY",
            "BINDING",
            "READ_FAILED",
            "CHANGED",
            "SOURCE_CHANGED",
            "SCAN_CANCELLED",
          ].includes(err.message)
            ? err.message
            : "CHECK_FAILED";
        s.run(
          "update tasks set payload_json=json_set(payload_json,'$.lastReview',?),updated_ms=? where id=? and status='REVIEW'",
          reason,
          w.now(),
          request.task,
        );
      }
    } finally {
      if (this.port.current()) {
        w.manual = undefined;
        w.busy = false;
      }
    }
  }
  private async returnToSource(
    r: Row,
    a: Box,
    b: Box,
    x: Stack,
    left: Baseline["src"],
    seq: number,
  ) {
    const i = r.src_slot;
    const opened = await this.port.visit(a, true, async () => {
      this.authorized();
      this.openInventory(a, x);
      check(
        a !== b &&
          equal(snap(a.slots), left) &&
          capacity(x, a.slots[i]) >= x.count &&
          this.permitted(a, i, x, "DEPOSIT"),
        "RETURN_UNSAFE",
      );
      if (this.port.nearby(b)) {
        this.wait(r.task_id, "PLAYER_ACTIVE");
        return;
      }
      this.renew(r.task_id, a, b);
      await this.leg(r.task_id, a, b, i, r.dst_slot, x, false, seq, true);
    });
    if (!opened) this.wait(r.task_id, "SOURCE_UNAVAILABLE");
  }
  async inspectCargo(proof: CargoInspection) {
    const r = this.row();
    check(
      r &&
        r.task_id === proof.task &&
        proof.valid() &&
        this.identity === proof.grant &&
        this.g.latch === "REVIEW" &&
        !this.g.armed &&
        !this.g.intent &&
        this.w.busy &&
        this.db.one(
          "select 1 from tasks where id=? and kind='TRANSFER' and status in ('RUNNING','WAITING')",
          proof.task,
        ),
      "BINDING",
    );
    this.shipment = JSON.parse(r.payload_json).shipment;
    this.transport = proof.slot;
    await this.reconcile(r, proof);
  }
  private async reconcile(r: Row, proof?: CargoInspection) {
    const s = this.db,
      w = this.w,
      task = r.task_id;
    const p: Payload = JSON.parse(r.payload_json),
      base: Baseline = JSON.parse(r.before_json);
    const a = w.box(r.src),
      b = w.box(r.dst),
      i = r.src_slot,
      x = p.cargo,
      n = r.planned;
    let j = r.dst_slot;
    check(
      p.driver === driver &&
        p.binding === this.identity &&
        p.ruleRevision === w.revision &&
        r.config_version === w.c.version &&
        a.generation === p.sourceGeneration &&
        b.generation === p.destinationGeneration &&
        x.movable &&
        x.recognition === "VANILLA" &&
        x.effectivePolicy === "NORMAL" &&
        x.variantId === r.variant_id &&
        x.count === n &&
        x.ruleRevision === w.revision &&
        base.src[i]?.[0] === x.variantId &&
        Number(base.src[i]?.[1]) >= n &&
        ["INPUT", "STORAGE", "OVERFLOW", "MIXED"].includes(a.role) &&
        (p.shipment
          ? b.role === "OUTPUT" &&
            ["STORAGE", "MIXED"].includes(a.role) &&
            this.delivery.matches(p.shipment, task, a, b, i, j, x.variantId, n)
          : ["STORAGE", "OVERFLOW", "EXCEPTION", "MIXED"].includes(b.role)),
      "BINDING",
    );
    const steps = s.rows(
      "select seq,action,confirmed_ms,after_json from transfer_steps where task_id=? order by seq",
      task,
    );
    if (!steps.length) {
      check(!proof && p.recoveredSlot === undefined, "ACK_UNKNOWN");
      check(!r.taken && !r.deposited && this.inventory(null), "CARGO_MISMATCH");
      this.finish(r, false);
      return;
    }
    const count = Number(base.src[i]![1]),
      taken = count === n ? 2 : n + 2;
    const returned = steps[taken]?.action === "RETURN";
    check(
      (steps.length === taken || steps.length === taken + 2) &&
        steps.every(
          (q, k) =>
            q.seq === k + 1 &&
            q.confirmed_ms != null &&
            q.after_json &&
            q.action === (k < taken ? "TAKE" : returned ? "RETURN" : "PUT"),
        ),
      "ACK_UNKNOWN",
    );
    const put = steps.length === taken + 2;
    const left = structuredClone(base.src);
    left[i] = count === n ? null : [x.variantId, count - n];
    const right = structuredClone(a === b ? left : base.dst);
    check(!right[j] || right[j]?.[0] === x.variantId, "DESTINATION");
    right[j] = [x.variantId, Number(right[j]?.[1] ?? 0) + n];
    const cargo = put ? null : x;
    const receipt = JSON.parse(steps[taken - 1].after_json);
    check(
      !receipt.cursor &&
        equal(snap(receipt.slots), [...left, ...snap(one(x, p.reserve))]),
      "ACK_UNKNOWN",
    );
    if (put) {
      const final = JSON.parse(steps.at(-1)!.after_json);
      check(
        !final.cursor &&
          equal(snap(final.slots), [
            ...(returned ? base.src : right),
            ...snap(one(null, this.life.reserve)),
          ]),
        "ACK_UNKNOWN",
      );
    }
    if (proof) {
      // This path can only examine existing receipts. No item clicks or order planning.
      check(
        !r.deposited &&
          (!returned || a !== b) &&
          (put
            ? r.phase === "DEPOSITING" && r.taken === n
            : (r.phase === "WITHDRAWING" && r.taken === 0) ||
              (r.phase === "IN_TRANSIT" && r.taken === n)),
        "ACCOUNTING",
      );
      const expected = new Map<Box, Baseline["src"]>([
        [a, returned ? base.src : left],
        [b, put && !returned ? right : a === b ? left : base.dst],
      ]);
      const stable = () =>
        proof.valid() &&
        this.inventory(cargo) &&
        !this.windowOpen &&
        [...expected].every(
          ([box, slots]) =>
            w.fresh(box) &&
            !this.port.nearby(box) &&
            this.port.topology(box) &&
            equal(snap(box.slots), slots),
        );
      check(this.inventory(cargo) && !this.windowOpen, "CARGO_MISMATCH");
      const dirty = new Map(
        [...expected.keys()].map((box) => [box, box.dirty]),
      );
      for (let pass = 0; pass < 2; pass++) {
        for (const [box, slots] of expected) {
          this.safe(true);
          check(
            !this.port.nearby(box) &&
              this.port.topology(box) &&
              this.inventory(cargo),
            "SITE_CHANGED",
          );
          check(
            await this.port.visit(
              box,
              true,
              async () => this.openInventory(box, cargo),
              task,
              slots,
            ),
            "SITE_UNAVAILABLE",
          );
          check(
            equal(snap(box.slots), slots) && this.inventory(cargo),
            box === a ? "SOURCE_CHANGED" : "DESTINATION_CHANGED",
          );
        }
        check(stable(), "SITE_CHANGED");
      }
      this.safe(true);
      proof.finalize = () => {
        check(
          stable() &&
            [...dirty].every(([box, d]) => box.dirty === d) &&
            equal(this.row(), r) &&
            equal(
              steps,
              s.rows(
                "select seq,action,confirmed_ms,after_json from transfer_steps where task_id=? order by seq",
                task,
              ),
            ),
          "SITE_CHANGED",
        );
        const claims = s.rows("select container_id,task_id from reservations");
        check(
          claims.length === expected.size &&
            claims.every(
              (q) =>
                q.task_id === task &&
                (q.container_id === a.uid || q.container_id === b.uid),
            ),
          "LEASE",
        );
        if (p.shipment)
          check(
            this.delivery.matches(p.shipment, task, a, b, i, j, x.variantId, n),
            "ORDER_CHANGED",
          );
        if (put) {
          this.finish(r, !returned, b, x);
          if (returned)
            s.run(
              "update tasks set status='FAILED',error_code='RETURNED' where id=?",
              task,
            );
          return { outcome: returned ? "RETURNED" : "COMPLETED", quantity: n };
        }
        check(
          this.permitted(a, i, x, "WITHDRAW") &&
            this.permitted(b, j, x, "DEPOSIT") &&
            capacity(x, b.slots[j]) >= n &&
            (!p.shipment || this.delivery.permitted(p.shipment.order)),
          "DESTINATION_CHANGED",
        );
        check(
          s.run(
            "update transfers set taken=planned,phase='IN_TRANSIT' where task_id=? and deposited=0",
            task,
          ).changes === 1,
          "ACCOUNTING",
        );
        if (p.shipment) this.delivery.taken(p.shipment, task);
        s.run(
          "update tasks set status='WAITING',recovery_state='WAITING_RECOVERY',error_code='ARM_REQUIRED',payload_json=?,updated_ms=? where id=?",
          JSON.stringify({ ...p, recoveredSlot: proof.slot }),
          w.now(),
          task,
        );
        s.run(
          "update reservations set expires_ms=? where task_id=?",
          w.now() + w.c.timing.reservationMs,
          task,
        );
        w.bag = x;
        return { outcome: "IN_TRANSIT", quantity: n };
      };
      return;
    }
    for (const box of new Set([a, b])) {
      if (this.port.nearby(box)) {
        if (!box.active) w.event(box, true);
        this.wait(task, "PLAYER_ACTIVE");
        return;
      }
      if (box.active) w.event(box, false);
      if (w.now() < Math.max(box.due, box.cool)) {
        this.wait(task, "COOLDOWN");
        return;
      }
    }
    if (this.bot.health < 18 || (this.bot.food < 20 && !w.c.s)) {
      this.wait(task, "VITALS");
      return;
    }
    this.safe(true);
    if (
      !(await this.port.visit(
        a,
        true,
        async () => this.openInventory(a, cargo),
        task,
        returned ? base.src : put && a === b ? right : left,
      ))
    ) {
      this.wait(task, "SOURCE_UNAVAILABLE");
      return;
    }
    check(
      equal(
        snap(a.slots),
        returned ? base.src : put && a === b ? right : left,
      ) && this.inventory(cargo),
      "SOURCE_CHANGED",
    );
    if (returned) {
      check(r.taken === n && a !== b, "RETURN_UNKNOWN");
      s.tx(() => {
        this.finish(r, false);
        s.run(
          "update tasks set status='FAILED',error_code='RETURNED' where id=?",
          task,
        );
      });
      this.retryAt = w.now() + 15000;
      return;
    }
    if (!put) {
      s.tx(() => {
        s.run(
          "update transfers set taken=planned,phase='IN_TRANSIT' where task_id=?",
          task,
        );
        if (p.shipment) this.delivery.taken(p.shipment, task);
      });
      w.bag = x;
      this.verifiedCargo = task;
      if (this.bot.food < 20) {
        this.wait(task, "VITALS", 500);
        return;
      }
    }
    if (put) {
      if (
        a !== b &&
        !(await this.port.visit(
          b,
          true,
          async () => this.openInventory(b, null),
          task,
          right,
        ))
      ) {
        this.wait(task, "DESTINATION_UNAVAILABLE");
        return;
      }
      check(
        equal(snap(b.slots), right) && this.inventory(null) && r.taken === n,
        "PUT_UNKNOWN",
      );
      this.finish(r, true, b, x);
      return;
    }
    if (!this.g.armed && this.g.intent && this.readyForResume()) this.grant();
    if (!this.g.armed) {
      this.wait(task, "ARM_REQUIRED");
      return;
    }
    if (p.shipment && !this.delivery.permitted(p.shipment.order)) {
      check(p.recoveredSlot === undefined, "ORDER_CHANGED");
      await this.returnToSource(r, a, b, x, left, taken);
      return;
    }
    const epoch = this.g.epoch;
    let full = false;
    const opened = await this.port.visit(b, true, async () => {
      this.authorized();
      check(epoch === this.g.epoch, "REVOKED");
      this.openInventory(b, x);
      if (!this.permitted(a, i, x, "WITHDRAW")) {
        this.wait(task, "SOURCE_UNAVAILABLE");
        return;
      }
      if (a === b) check(equal(snap(a.slots), left), "SOURCE_CHANGED");
      const changed = !equal(snap(b.slots), a === b ? left : base.dst);
      if (p.recoveredSlot !== undefined) check(!changed, "DESTINATION_CHANGED");
      if (p.shipment) check(!changed, "OUTPUT_CHANGED");
      if (changed) {
        if (b.role === "STORAGE" && !b.category && b.slots.some(Boolean)) {
          full = true;
          return;
        }
        j = b.slots.findIndex(
          (d, k) => capacity(x, d) >= n && this.permitted(b, k, x, "DEPOSIT"),
        );
      }
      if (
        j < 0 ||
        capacity(x, b.slots[j]) < n ||
        !this.permitted(b, j, x, "DEPOSIT")
      ) {
        full = true;
        return;
      }
      const baseline = changed
        ? { ...base, originalDst: base.dst, dst: snap(b.slots) }
        : base;
      s.tx(() => {
        this.renew(task, a, b);
        s.run(
          "update tasks set status='RUNNING',error_code=null,recovery_state=null,updated_ms=? where id=?",
          w.now(),
          task,
        );
        check(
          s.run(
            "update transfers set dst_slot=?,dst_version=?,before_json=? where task_id=? and phase='IN_TRANSIT'",
            j,
            b.version,
            JSON.stringify(baseline),
            task,
          ).changes === 1,
          "STALE_PLAN",
        );
      });
      await this.leg(task, a, b, i, j, x, false, taken);
    });
    if (p.recoveredSlot !== undefined) check(!full, "DESTINATION_CHANGED");
    if (!opened) this.wait(task, "DESTINATION_UNAVAILABLE");
    else if (full && p.shipment) this.wait(task, "OUTPUT_BLOCKED");
    else if (full && !(await this.redirect(r, p, base, a, b)))
      await this.returnToSource(r, a, b, x, left, taken);
  }

  private wait(task: string, reason: string, ms = 3000) {
    this.retryAt = this.w.now() + ms;
    this.db.run(
      "update tasks set status='WAITING',recovery_state='WAITING_RECOVERY',error_code=?,due_ms=?,updated_ms=? where id=?",
      reason,
      this.retryAt,
      this.w.now(),
      task,
    );
  }
  private get life() {
    return this.port.life;
  }
  private pollFood = 0;
  private lastSupplyCheck = -1;
  private filling = false;
  private foodEpoch = -1;
  private foodIdentity = "";
  authorizeFood() {
    check(
      this.ready() &&
        this.w.c.s &&
        !this.g.armed &&
        !this.g.intent &&
        !this.row() &&
        this.life.food < 20 &&
        this.life.status.phase === "VERIFIED",
      "NOT_READY",
    );
    this.foodEpoch = this.g.epoch;
    this.foodIdentity = this.identity;
  }
  private foodAccess() {
    this.safe(true);
    check(
      this.qualified &&
        this.w.busy &&
        ((this.g.armed &&
          this.epoch === this.g.epoch &&
          this.g.sessionIdentity === this.identity) ||
          (this.foodEpoch === this.g.epoch &&
            this.foodIdentity === this.identity &&
            !this.g.armed)),
      "REVOKED",
    );
  }
  private async eat(cargo: Stack | null) {
    const life = this.life,
      b = this.bot,
      w = this.w,
      x = life.reserve,
      id = randomUUID(),
      old = b.quickBarSlot;
    this.foodAccess();
    check(
      life.valid(x, life.origin) &&
        this.inventory(cargo) &&
        !this.windowOpen &&
        Number.isInteger(old) &&
        old >= 0 &&
        old < 8,
      "RESERVE_CHANGED",
    );
    b.clearControlStates();
    await b.look(b.entity.yaw, Math.PI / 2, true);
    this.foodAccess();
    if (b.food === 20 || b.blockAtCursor(5) || b.entityAtCursor(5)) {
      life.block = "EAT_OBSTRUCTED";
      return;
    }
    const before = b.food;
    check(
      !this.windowOpen && this.inventory(cargo) && b.quickBarSlot === old,
      "RESERVE_CHANGED",
    );
    this.db.run(
      "insert into survival_actions values(?,?,?,'EAT',null,?,1,null,?,'INTENT',?,null)",
      id,
      w.c.warehouse.id,
      life.epoch,
      x.variantId,
      w.now(),
      JSON.stringify({
        food: before,
        reserve: x,
        origin: life.origin,
        selected: old,
        cargo: snap([cargo]),
      }),
    );
    const next = x.count === 1 ? null : { ...x, count: x.count - 1 };
    const epoch = this.g.epoch;
    let changed = false,
      health = false;
    const onSlot = (slot: number) => {
      if (slot === 44 && (b.inventory.slots[44]?.count ?? 0) !== x.count)
        changed = true;
    };
    const onHealth = () => {
      if (b.food > before) health = true;
    };
    b.inventory.on("updateSlot", onSlot);
    b.on("health", onHealth);
    try {
      b.setQuickBarSlot(8);
      check(same([this.stack(b.heldItem, "food")], [x]), "RESERVE_CHANGED");
      b.activateItem();
      const end = w.now() + life.profile.hunger.confirmationMs;
      do {
        await delay(50, undefined, { signal: this.port.signal });
        this.foodAccess();
        check(
          !this.windowOpen &&
            b.quickBarSlot === 8 &&
            b.food >= before &&
            w.now() <= end,
          "EAT_UNKNOWN",
        );
        if (changed)
          check(
            same([this.stack(b.inventory.slots[44], "food")], [next]),
            "EAT_UNKNOWN",
          );
      } while (!changed || !health);
    } finally {
      b.inventory.off("updateSlot", onSlot);
      b.off("health", onHealth);
      if (this.port.current()) {
        b.deactivateItem();
        if (this.g.epoch === epoch) b.setQuickBarSlot(old);
      }
    }
    await delay(100);
    this.foodAccess();
    check(
      !this.windowOpen &&
        b.quickBarSlot === old &&
        b.food > before &&
        this.inventory(cargo, next),
      "EAT_UNKNOWN",
    );
    life.reserve = next;
    if (!next) life.origin = "";
    life.confirm(id, 1);
    life.block = "";
  }
  private supplyPlan(only?: Box, own?: string, skip = new Set<string>()) {
    const w = this.w,
      l = this.life,
      p = l.profile.supply;
    const free = (a: Box) =>
      w.fresh(a) &&
      this.port.topology(a) &&
      !this.port.nearby(a) &&
      !this.db.one(
        "select 1 from reservations where container_id=? and task_id<>?",
        a.uid,
        own ?? "",
      ) &&
      this.g.allows(keys(a), "OPEN");
    for (const origin of ["SUPPLY", "WAREHOUSE"]) {
      const ordinary = origin === "WAREHOUSE";
      if (
        (ordinary && !p.warehouse.enabled) ||
        (l.reserve && origin !== l.origin)
      )
        continue;
      const boxes = (
        ordinary
          ? w.boxes.filter(stock)
          : p.sources.flatMap((label) =>
              w.boxes.filter(
                (a) =>
                  a.id === label &&
                  a.role === "READ_ONLY" &&
                  this.db.one(
                    "select 1 from supply_sources where container_id=?",
                    a.uid,
                  ),
              ),
            )
      ).filter(free);
      for (const food of ordinary ? p.warehouse.allowedFoods : p.foods) {
        const slots = boxes.flatMap((a) =>
          a.slots.flatMap((x, i) =>
            l.valid(x, origin) &&
            x.baseId === food &&
            x.effectivePolicy === "NORMAL" &&
            (!l.reserve || x.variantId === l.reserve.variantId) &&
            l.eligible(a, i, x)
              ? [{ a, i, x }]
              : [],
          ),
        );
        for (const { a, i, x } of slots) {
          if (skip.has(a.uid) || (only && a !== only)) continue;
          const available = slots.reduce(
            (n, y) => n + (y.x.variantId === x.variantId ? y.x.count : 0),
            0,
          );
          const minimum = ordinary ? p.warehouse.minRemainingPerFood : 0;
          const n = Math.min(
            available - minimum,
            x.count,
            Math.min(p.targetReserve, x.maxStack) - (l.reserve?.count ?? 0),
          );
          if (n > 0) return { a, i, x, n, origin, available, minimum, food };
        }
      }
    }
  }
  private async replenish(a: Box) {
    const w = this.w,
      life = this.life,
      db = this.db,
      b = this.bot,
      task = randomUUID();
    let expected: ReturnType<typeof snap> = [],
      next: Stack | null = null,
      origin = "",
      n = 0;
    await this.port.visit(a, true, async () => {
      this.foodAccess();
      this.openInventory(a, null);
      const plan = this.supplyPlan(a);
      if (!plan || b.quickBarSlot === 8 || b.inventory.slots[45]) return;
      const { i, x, available, minimum, food } = plan;
      n = plan.n;
      origin = plan.origin;
      next = { ...x, count: (life.reserve?.count ?? 0) + n };
      expected = snap(a.slots);
      expected[i] = x.count === n ? null : [x.variantId, x.count - n];
      const t = w.now(),
        version = a.version,
        dirty = a.dirty,
        win = b.currentWindow;
      db.tx(() => {
        check(!this.row() && !db.one("select 1 from reservations"), "LEASE");
        db.run(
          "insert into tasks(id,warehouse_id,kind,priority,dedupe_key,config_version,status,payload_json,due_ms,created_ms,updated_ms) values(?,?,'RESTOCK',1,'RESTOCK',?,'RUNNING','{}',?,?,?)",
          task,
          w.c.warehouse.id,
          w.c.version,
          t,
          t,
          t,
        );
        db.run(
          "insert into reservations values(?,?,?)",
          a.uid,
          task,
          t + w.c.timing.reservationMs,
        );
        db.run(
          "insert into survival_actions values(?,?,?,'RESTOCK',?,?,?,null,?,'INTENT',?,null)",
          task,
          w.c.warehouse.id,
          life.epoch,
          origin === "SUPPLY" ? a.uid : null,
          x.variantId,
          n,
          t,
          JSON.stringify({
            sourceKind: origin,
            containerId: a.uid,
            generation: a.generation,
            slot: i,
            taskId: task,
            version,
            available,
            minimum,
            food,
            old: life.reserve,
            source: snap(a.slots),
            expected,
          }),
        );
      });
      const valid = () => {
        this.foodAccess();
        const now = this.supplyPlan(a, task);
        return (
          String(b.blockAtCursor(4)?.position.toArray()) === String(a.at) &&
          !!win &&
          b.currentWindow === win &&
          dirty === a.dirty &&
          version === a.version &&
          now?.i === i &&
          now.x === x &&
          now.n >= n &&
          !!db.one(
            "select 1 from reservations where task_id=? and expires_ms>?",
            task,
            w.now(),
          )
        );
      };
      await confirmedPaperLeg({
        bot: b,
        w,
        db,
        task,
        seq: 0,
        a,
        take: true,
        restock: true,
        index: i,
        count: n,
        signal: this.port.signal,
        inspect: this.inspect,
        valid,
      });
    });
    if (!n) return false;
    this.foodAccess();
    check(
      await this.port.visit(
        a,
        true,
        async () => this.openInventory(a, null, next),
        task,
        expected,
      ),
      "RESTOCK_UNKNOWN",
    );
    this.foodAccess();
    check(
      equal(snap(a.slots), expected) && this.inventory(null, next) && !!next,
      "RESTOCK_UNKNOWN",
    );
    db.tx(() => {
      life.reserve = next;
      life.origin = origin;
      life.confirm(task, n);
      db.run(
        "update tasks set status='DONE',updated_ms=? where id=?",
        w.now(),
        task,
      );
      db.run("delete from reservations where task_id=?", task);
    });
    this.filling = (life.reserve?.count ?? 0) < life.profile.supply.targetReserve;
    life.block = "";
    return true;
  }
  private async feed(pending?: Row) {
    const l = this.life,
      w = this.w,
      p = w.c.s;
    if (
      !p ||
      !this.qualified ||
      (!this.g.armed && this.foodEpoch !== this.g.epoch)
    )
      return false;
    if (this.bot.food === 20 && !this.g.armed) {
      this.foodEpoch = -1;
      return false;
    }
    const hungry = this.bot.food < 20;
    if (w.boxes.some((a) => (a.changed ?? 0) > this.lastSupplyCheck))
      this.pollFood = 0;
    if (
      pending &&
      (!hungry ||
        !w.bag ||
        pending.phase !== "IN_TRANSIT" ||
        this.verifiedCargo !== pending.task_id)
    )
      return false;
    if (!hungry && (w.now() < this.pollFood || this.bot.health < 18))
      return false;
    this.foodAccess();
    check(!this.windowOpen && this.inventory(w.bag), "CARGO_MISMATCH");
    if (l.reserve && !l.valid(l.reserve, l.origin)) {
      l.block = "FOOD_POLICY";
      return hungry;
    }
    if (hungry && l.reserve && p.hunger.autoEat) {
      await this.eat(w.bag);
      if (this.bot.food === 20) this.foodEpoch = -1;
      return true;
    }
    const count = l.reserve?.count ?? 0;
    if (count < p.supply.reserveBelow) this.filling = true;
    if (count >= p.supply.targetReserve) this.filling = false;
    if (
      !pending &&
      this.filling &&
      p.supply.autoResupply &&
      w.now() >= this.pollFood &&
      this.bot.food > 6
    ) {
      const skip = new Set<string>();
      for (let i = 0; i < w.boxes.length; i++) {
        const a = this.supplyPlan(undefined, undefined, skip)?.a;
        if (!a) break;
        skip.add(a.uid);
        if (await this.replenish(a)) return true;
        this.foodAccess();
      }
      this.lastSupplyCheck = w.now();
      this.pollFood = w.now() + p.supply.pollMs;
    }
    l.block = hungry ? "FOOD_REQUIRED" : this.filling ? "SUPPLY_LOW" : "";
    return hungry;
  }

  async step() {
    const w = this.w,
      g = this.g;
    if (
      !this.eligible ||
      w.busy ||
      g.latch !== "NONE" ||
      w.now() < this.retryAt
    )
      return;
    const epoch = g.epoch;
    w.busy = true;
    try {
      const pending = this.row();
      this.transport = pending
        ? (JSON.parse(pending.payload_json).recoveredSlot ?? 0)
        : 0;
      if (await this.feed(pending)) return;
      this.shipment = pending
        ? JSON.parse(pending.payload_json).shipment
        : undefined;
      if (pending) {
        if (
          !g.armed &&
          !g.intent &&
          this.verifiedCargo === pending.task_id &&
          pending.error_code === "ARM_REQUIRED"
        )
          return;
        await this.reconcile(pending);
        return;
      }
      if (!g.armed && g.intent && this.readyForResume()) this.grant();
      if (!g.armed || !this.qualified) return;
      if (this.bot.food < 20 || this.bot.health < 18) return;
      check(this.inventory(null), "CARGO_MISMATCH");
      const order = this.delivery.next();
      this.shipment = order?.shipment;
      const m =
        order?.move ??
        w.plan() ??
        (w.c.policy.autoCompact ? w.plan(true) : undefined);
      if (m) await this.begin(m);
    } catch (err) {
      if (!this.port.current()) return;
      const msg = err instanceof Error ? err.message : "";
      const reason = /^[A-Z_]{1,48}$/.test(msg) ? msg : "TRANSFER_UNKNOWN";
      this.releaseTimer();
      if (
        (g.epoch !== epoch || g.latch !== "NONE") &&
        !this.db.one("select 1 from survival_actions where state='INTENT'") &&
        !this.db.one(
          "select 1 from transfer_steps s join transfers t on s.task_id=t.task_id where s.confirmed_ms is null and t.phase not in ('COMPLETED','CANCELLED')",
        )
      )
        return;
      if (
        this.db.run(
          "update survival_actions set state='REVIEW' where state='INTENT'",
        ).changes
      ) {
        this.life.block = "SURVIVAL_REVIEW";
        this.db.run(
          "update tasks set status='REVIEW',error_code=?,updated_ms=? where kind='RESTOCK' and status='RUNNING'",
          reason,
          w.now(),
        );
      }
      g.stop("REVIEW");
      this.qualified = false;
      const rows = this.db.rows(pendingSQL);
      for (const row of rows) {
        const link = JSON.parse(row.payload_json).shipment;
        if (link) this.delivery.review(link.order);
        this.db.run(
          "update tasks set status='REVIEW',error_code=?,updated_ms=? where id=?",
          reason,
          w.now(),
          row.task_id,
        );
        this.db.run(
          "update transfers set phase='REVIEW' where task_id=?",
          row.task_id,
        );
      }
    } finally {
      if (this.port.current()) w.busy = false;
    }
  }
}
