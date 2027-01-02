import { randomUUID as uuid } from "node:crypto";
import { check, walk, type Pos } from "../config.js";
import { World, keys, stock, same, type Box } from "../world.js";
import type { Stack } from "../items/index.js";
const safe = new Set(
  [
    "bread",
    "baked_potato",
    "cooked_beef",
    "cooked_chicken",
    "cooked_porkchop",
    "golden_carrot",
    "carrot",
    "apple",
    "cooked_mutton",
    "cooked_cod",
    "cooked_salmon",
  ].map((x) => "minecraft:" + x),
);
export class Survival {
  sampledAt: number | null = null;
  oxygen: number | null = null;
  position: Pos | null = null;
  lastDeath = "";
  food = 20;
  hp = 20;
  maxHp = 20;
  danger = false;
  hurt = -Infinity;
  reserve: Stack | null = null;
  origin = "";
  block = "";
  epoch = 0;
  homeCalls = 0;
  foodOnly = false;
  constructor(public w: World) {
    if (!w.c.s) this.block = "SURVIVAL_NOT_CONFIGURED";
    this.epoch = this.w.db.one("select max(epoch) n from death_cases").n ?? 0;
    const last = w.db.one(
      "select after_json from survival_actions where state='CONFIRMED' order by rowid desc",
    );
    if (last && w.c.s) {
      const data = JSON.parse(last.after_json);
      this.origin = data.origin;
      this.reserve = data.reserve;
      if (w.c.sim) this.food = data.food;
    }
  }
  get profile() {
    check(this.w.c.s);
    return this.w.c.s;
  }
  get status() {
    const s = this.w.db,
      l = s.one(
        "select actual,before_json,started_ms from survival_actions where kind='RESTOCK' and state='CONFIRMED' order by rowid desc",
      );
    return {
      epoch: this.epoch,
      hp: this.hp,
      maxHp: this.maxHp,
      food: this.food,
      danger: this.danger,
      reserve: this.reserve?.count ?? 0,
      source: this.origin,
      warehouse: this.w.c.s?.supply.warehouse,
      block: this.block,
      phase: s.one("select phase from death_cases order by epoch desc")?.phase,
      observedAt: this.w.c.sim ? this.w.now() : this.sampledAt,
      oxygen: this.oxygen,
      last: l && {
        qty: l.actual,
        at: l.started_ms,
        source: JSON.parse(l.before_json).sourceKind,
      },
      consumed: s.one(
        "select coalesce(sum(actual),0) n from survival_actions where kind='EAT'",
      ).n,
    };
  }
  valid(x: Stack | null, origin: string): x is Stack {
    const p = this.profile.supply;
    return (
      !!x &&
      x.recognition === "VANILLA" &&
      x.movable &&
      safe.has(x.baseId) &&
      (origin === "SUPPLY"
        ? p.foods.includes(x.baseId)
        : origin === "WAREHOUSE" &&
          p.warehouse.enabled &&
          p.warehouse.allowedFoods.includes(x.baseId))
    );
  }
  get allowed() {
    const g = this.w.safety;
    return (
      this.w.c.sim &&
      g.connected &&
      (g.armed || this.foodOnly) &&
      g.latch === "NONE" &&
      !this.w.busy &&
      !this.w.cursor &&
      !this.danger &&
      this.hp > 0
    );
  }
  eligible(a: Box, i: number, x: Stack) {
    return (
      this.w.fresh(a) &&
      !this.w.held(a, i) &&
      this.w.safety.allows(keys(a, i, x), "WITHDRAW") &&
      same(a.slots, a.physical)
    );
  }
  restock(before = () => {}) {
    const w = this.w,
      p = this.profile.supply,
      s = w.db;
    if (!this.allowed || !p.autoResupply || w.bag) return;
    const sources = p.sources.map((l) => w.box(l));
    for (const origin of ["SUPPLY", "WAREHOUSE"]) {
      const ordinary = origin === "WAREHOUSE";
      if (
        (ordinary && !p.warehouse.enabled) ||
        (this.reserve && this.origin !== origin)
      )
        continue;
      const boxes = ordinary ? w.boxes.filter(stock) : sources;
      for (const food of ordinary ? p.warehouse.allowedFoods : p.foods)
        for (const a of boxes)
          for (const [i, x] of a.slots.entries()) {
            if (
              !this.valid(x, origin) ||
              x.baseId !== food ||
              (this.reserve && this.reserve.variantId !== x.variantId) ||
              !this.eligible(a, i, x)
            )
              continue;
            before();
            if (!this.allowed || !this.eligible(a, i, x) || a.slots[i] !== x)
              return;
            const available = boxes.reduce(
              (sum, b) =>
                sum +
                b.slots.reduce(
                  (n, y, k) =>
                    n +
                    (y?.variantId === x.variantId && this.eligible(b, k, y)
                      ? y.count
                      : 0),
                  0,
                ),
              0,
            );
            const n = Math.min(
              available - (ordinary ? p.warehouse.minRemainingPerFood : 0),
              x.count,
              Math.min(x.maxStack, p.targetReserve) -
                (this.reserve?.count ?? 0),
            );
            if (n <= 0) continue;
            const id = uuid(),
              t = w.now(),
              old = this.reserve?.count ?? 0;
            s.tx(() => {
              s.run(
                "insert into tasks(id,warehouse_id,kind,priority,dedupe_key,config_version,status,payload_json,due_ms,created_ms,updated_ms) values(?,?,'RESTOCK',1,'RESTOCK',?,'RUNNING','{}',?,?,?)",
                id,
                w.c.warehouse.id,
                w.c.version,
                t,
                t,
                t,
              );
              s.run(
                "insert into reservations values(?,?,?)",
                a.uid,
                id,
                t + w.c.timing.reservationMs,
              );
              s.run(
                "insert into survival_actions values(?,?,?,'RESTOCK',?,?,?,null,?,'INTENT',?,null)",
                id,
                w.c.warehouse.id,
                this.epoch,
                ordinary ? null : a.uid,
                x.variantId,
                n,
                t,
                JSON.stringify({
                  sourceKind: origin,
                  containerId: a.uid,
                  generation: a.generation,
                  slot: i,
                  taskId: id,
                  version: a.version,
                  food,
                  available,
                  old,
                  count: x.count,
                }),
              );
            });
            a.physical[i] = x.count === n ? null : { ...x, count: x.count - n };
            this.reserve = { ...x, count: old + n };
            this.origin = origin;
            s.tx(() => {
              check(
                w.scan(a, a.dirty, id) &&
                  x.count - (a.slots[i]?.count ?? 0) === n &&
                  this.reserve!.count - old === n,
              );
              this.confirm(id, n);
              s.run("update tasks set status='DONE' where id=?", id);
              s.run("delete from reservations where task_id=?", id);
            });
            if (this.reserve.count >= p.targetReserve) return;
          }
    }
  }
  confirm(id: string, n: number) {
    const result = this.w.db.run(
      "update survival_actions set state='CONFIRMED',actual=?,after_json=? where id=? and state='INTENT' and planned=? and json_extract(before_json,'$.pending') is null",
      n,
      JSON.stringify({
        food: this.food,
        reserve: this.reserve,
        origin: this.origin,
      }),
      id,
      n,
    );
    check(result.changes === 1, "SURVIVAL_REVIEW");
  }
  tick(observe = (food: number) => food + 5) {
    if (!this.allowed) return;
    if (
      !Number.isInteger(this.food) ||
      this.food < 0 ||
      this.food > 20 ||
      !(this.maxHp > 0)
    ) {
      this.block = "NO_DATA";
      return;
    }
    const p = this.profile;
    this.block = "";
    while (this.food < 20 && this.allowed && p.hunger.autoEat) {
      if (!this.reserve) this.restock();
      const x = this.reserve;
      if (!this.valid(x, this.origin)) {
        this.block = "FOOD_UNAVAILABLE";
        return;
      }
      const id = uuid(),
        s = this.w.db;
      s.run(
        "insert or ignore into item_variants values(?,?,?,?,?,?,?,?,?,?)",
        x.variantId,
        x.baseId,
        "sim",
        x.maxStack,
        x.variantId,
        +x.movable,
        x.recognition,
        x.logicalId,
        x.ruleRevision,
        x.effectivePolicy,
      );
      s.run(
        "insert into survival_actions values(?,?,?,'EAT',null,?,1,null,?,'INTENT',?,null)",
        id,
        this.w.c.warehouse.id,
        this.epoch,
        x.variantId,
        this.w.now(),
        JSON.stringify({ food: this.food, count: x.count }),
      );
      const next = Math.min(observe(this.food), 20);
      if (!Number.isInteger(next) || next <= this.food) {
        this.w.safety.stop("REVIEW");
        this.foodOnly = false;
        this.block = "ACK_UNKNOWN";
        return;
      }
      this.reserve = x.count === 1 ? null : { ...x, count: x.count - 1 };
      this.food = next;
      this.confirm(id, 1);
    }
    if (this.food === 20) this.foodOnly = false;
    if ((this.reserve?.count ?? 0) < p.supply.reserveBelow) this.restock();
    if (!this.reserve) this.block = "FOOD_UNAVAILABLE";
  }
  get ready() {
    return (
      this.hp / this.maxHp >= 0.9 &&
      this.w.now() - this.hurt >= 10000 &&
      !this.danger &&
      this.food === 20 &&
      !this.foodOnly
    );
  }
  death(
    after: Stack | null,
    inside: boolean,
    landing?: Pos,
    permit = false,
    eventId = uuid() as string,
  ) {
    check(this.w.c.sim && eventId && eventId !== this.lastDeath, "STALE_PLAN");
    this.lastDeath = eventId;
    const w = this.w,
      s = w.db,
      g = w.safety,
      d = this.profile.death,
      id = uuid(),
      before = w.bag,
      authorized = this.allowed;
    this.foodOnly = false;
    g.stop("REVIEW");
    s.run(
      "insert into death_cases(id,warehouse_id,epoch,died_ms,phase,before_json) values(?,?,?,?,'DEAD',?)",
      id,
      w.c.warehouse.id,
      ++this.epoch,
      w.now(),
      JSON.stringify({
        before,
        reserve: this.reserve,
        cursor: w.cursor,
        connection: g.epoch,
      }),
    );
    let located = inside;
    if (
      !inside &&
      authorized &&
      d.home.enabled &&
      d.home.allowedFrom.includes(w.c.warehouse.dimension) &&
      s.run(
        "update death_cases set phase='RETURNING',home_intent_ms=? where id=? and home_intent_ms is null",
        w.now(),
        id,
      ).changes
    ) {
      this.homeCalls++;
      located =
        !!landing &&
        walk(w.c.warehouse, landing) &&
        Math.hypot(...landing.map((x, i) => x - d.home.expectedLanding[i])) <=
          d.home.radius;
    }
    w.bag = after;
    const unaccounted = Math.max(
      0,
      (before?.count ?? 0) -
        (before?.variantId === after?.variantId ? (after?.count ?? 0) : 0),
    );
    const phase =
      located &&
      !w.cursor &&
      before?.variantId === after?.variantId &&
      before?.count === after?.count
        ? "VERIFIED"
        : "REVIEW";
    s.run(
      "update death_cases set phase=?,after_json=?,reason=? where id=?",
      phase,
      JSON.stringify({ after, unaccounted }),
      unaccounted ? "UNACCOUNTED" : null,
      id,
    );
    if (
      phase === "VERIFIED" &&
      authorized &&
      !s.one("select id from death_cases where phase='REVIEW'")
    ) {
      g.stop();
      g.armed = permit && d.resumeAfterVerifiedDeath && this.ready;
    }
    return {
      phase,
      unaccounted,
      remainingAction: phase === "VERIFIED" && after ? "PUT_ONLY" : null,
      armed: g.armed,
      homeCalls: this.homeCalls,
    };
  }
}
