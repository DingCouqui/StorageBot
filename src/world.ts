import { randomUUID as uuid } from "node:crypto";
import { check, inside, type Pos, type Warehouse } from "./config.js";
import {
  capacity,
  classify,
  type Registry,
  type Stack,
} from "./items/index.js";
import { Safety } from "./recovery.js";
import type { Store } from "./store.js";
export type Slots = (Stack | null)[];
export type Box = Warehouse["containers"][number] & {
  uid: string;
  generation: number;
  slots: Slots;
  physical: Slots;
  version: number;
  dirty: number;
  active: boolean;
  cool: number;
  due: number;
  last: number;
  ok: boolean;
  other?: Pos;
  changed?: number;
};
export type Move = {
  a: Box;
  b: Box;
  i: number;
  j: number;
  n: number;
  v: string;
  av: number;
  bv: number;
};
export const snap = (slots: Slots) =>
  slots.map((s) => (s ? [s.variantId, s.count] : null));
export const same = (a: Slots, b: Slots) =>
  JSON.stringify(snap(a)) === JSON.stringify(snap(b));
export const stock = (a: Box) => ["STORAGE", "MIXED"].includes(a.role);
export const keys = (a: Box, i?: number, s?: Stack) => [
  a.uid,
  a.uid + ":" + a.generation,
  a.id,
  a.zone ?? "",
  a.uid + ":" + i,
  s?.variantId ?? "",
  s?.logicalId ?? "",
  s?.baseId ?? "",
  a.uid + ":" + s?.variantId,
];
export class World {
  resident?: import("./adapters/resident.js").Resident;
  manual?: { task: string; reason: string; expires: number; epoch: number };
  probeRequest?: { id: string; epoch: number };
  recheckTransfer(manual?: { task: string; reason: string }) {
    if (this.manual && this.manual.expires <= this.now())
      this.manual = undefined;
    const s = this.db,
      g = this.safety;
    check(
      this.c.mode === "live" &&
        !this.busy &&
        !this.manual &&
        g.latch === "REVIEW" &&
        !this.resident?.windowOpen,
      "NOT_READY",
    );
    s.tx(() => {
      const rows = s.rows(
        "select j.id,j.payload_json from tasks j join transfers t on t.task_id=j.id where j.kind='TRANSFER' and j.status='REVIEW' and t.phase='REVIEW' and j.config_version=?",
        this.c.version,
      );
      check(
        rows.length === 1 &&
          JSON.parse(rows[0].payload_json).driver === "resident-paper-2641-v1",
        "NOT_READY",
      );
      const id = rows[0].id;
      check(
        !s.one(
          "select id from tasks where status in ('RUNNING','REVIEW') and id<>? union select id from survival_actions where state in ('INTENT','REVIEW') union select id from death_cases where phase not in ('CLOSED','VERIFIED')",
          id,
        ) &&
          (manual ||
            !s.one(
              "select 1 from transfer_steps where task_id=? and confirmed_ms is null",
              id,
            )),
        "NOT_READY",
      );
      if (manual) {
        check(
          manual.task === id &&
            ["RESTORED_SOURCE", "RECONCILED_EXTERNALLY"].includes(
              manual.reason,
            ),
          "STALE_PLAN",
        );
        this.manual = {
          ...manual,
          expires: this.now() + 120000,
          epoch: g.epoch,
        };
        return;
      }
      s.run(
        "update tasks set status='WAITING',updated_ms=?,recovery_state='RECOVERING' where id=?",
        this.now(),
        id,
      );
      s.run("update transfers set phase='RECOVERING' where task_id=?", id);
      g.stop();
    });
  }
  boxes: Box[] = [];
  bag: Stack | null = null;
  cursor: Stack | null = null;
  busy = false;
  safety: Safety;
  items: Registry = [];
  revision = 0;
  fields = new Map<string, Record<string, any>>();
  constructor(
    public db: Store,
    public now = Date.now,
  ) {
    const w = db.c.warehouse;
    this.safety = new Safety(db, now);
    this.revision = db.meta.ruleRevision;
    if (this.revision)
      this.items = JSON.parse(
        db.one(
          "select rules_json from rule_history where revision=?",
          this.revision,
        ).rules_json,
      );
    const known = new Set(w.containers.map((a) => a.id));
    const found: Warehouse["containers"] = db
      .rows(
        "select * from containers where role='READ_ONLY' and retired_ms is null",
      )
      .filter((r) => !known.has(r.label))
      .map((r) => ({
        id: r.label,
        kind: r.kind,
        role: "READ_ONLY",
        at: [r.x, r.y, r.z],
      }));
    for (const a of [...w.containers, ...found]) {
      if (a.role === "IGNORED") continue;
      let row = db.one(
        "select * from containers where label=? and retired_ms is null",
        a.id,
      );
      if (!row) {
        if (
          a.kind === "double_chest" ||
          (!db.c.sim &&
            db.one(
              "select 1 from containers where label=? and retired_ms is not null",
              a.id,
            ))
        )
          continue;
        db.run(
          "insert into containers(id,warehouse_id,label,generation,x,y,z,kind,role,zone_id,category_id,capacity) values(?,?,?,?,?,?,?,?,?,?,?,27)",
          uuid(),
          w.id,
          a.id,
          this.generation(a.at, a.id),
          ...a.at,
          a.kind,
          a.role,
          a.zone ?? null,
          a.category ?? null,
        );
        row = db.one(
          "select * from containers where label=? and retired_ms is null",
          a.id,
        );
      }
      const priority = db.c.s?.supply.sources.indexOf(a.id) ?? -1;
      if (priority >= 0)
        db.run(
          "insert or ignore into supply_sources values(?,?)",
          row.id,
          priority,
        );
      const slots: Slots = Array(row.capacity).fill(null);
      for (const v of db.rows(
        "select * from container_slots join item_variants on variant_id=id where container_id=?",
        row.id,
      )) {
        const item = this.stack(v.registry_name, v.qty, {}, v.max_stack);
        slots[v.slot] =
          item.variantId === v.id
            ? item
            : {
                ...item,
                variantId: v.id,
                movable: false,
                effectivePolicy: "READ_ONLY",
                recognition: "PENDING",
                category: null,
                reasonCodes: ["RECHECK"],
              };
      }
      this.boxes.push({
        ...a,
        at: [row.x, row.y, row.z],
        other: row.other_half_json
          ? JSON.parse(row.other_half_json)
          : undefined,
        changed: row.changed_ms ?? undefined,
        category: row.category_id ?? undefined,
        uid: row.id,
        generation: row.generation,
        slots,
        physical: structuredClone(slots),
        version: row.version,
        dirty: row.dirty_seq,
        active: false,
        cool: row.cooldown_until_ms ?? 0,
        due:
          row.dirty_ms == null ? 0 : row.dirty_ms + db.c.timing.lidDebounceMs,
        last: row.scanned_ms ?? -1,
        ok: false,
      });
    }
  }
  discover(pair: Pos[], kind: "barrel" | "chest") {
    const wh = this.c.warehouse,
      at = pair[0];
    if (
      this.c.sim ||
      !at ||
      !wh.discover.includes(kind) ||
      pair.length > 2 ||
      pair.some(
        (p) =>
          !inside(wh.bounds, p) ||
          wh.denyAreas.some((d) => inside(d, p)) ||
          wh.containers.some((c) => String(c.at) === String(p)) ||
          this.boxes.some(
            (a) => String(a.at) === String(p) || String(a.other) === String(p),
          ),
      )
    )
      return;
    const label = "found." + at.join(".");
    if (wh.containers.some((a) => a.id === label)) return;
    const uid = uuid(),
      generation = this.generation(at, label),
      capacity = 27 * pair.length,
      zone = wh.zones.find((z) => inside(z, at))?.id,
      other = pair[1],
      type = other ? "double_chest" : kind;
    this.db.tx(() => {
      this.db.run(
        "insert into containers(id,warehouse_id,label,generation,x,y,z,other_half_json,kind,role,zone_id,capacity) values(?,?,?,?,?,?,?,?,?,'READ_ONLY',?,?)",
        uid,
        wh.id,
        label,
        generation,
        ...at,
        other ? JSON.stringify(other) : null,
        type,
        zone ?? null,
        capacity,
      );
      this.db.run("update warehouses set revision=revision+1");
    });
    this.boxes.push({
      id: label,
      uid,
      generation,
      kind: type,
      at,
      other,
      role: "READ_ONLY",
      zone,
      version: 0,
      dirty: 0,
      last: -1,
      slots: Array(capacity).fill(null),
      physical: Array(capacity).fill(null),
      ok: false,
      active: false,
      cool: 0,
      due: 0,
    });
  }
  retire(a: Box, confirmed: boolean) {
    a.ok = false;
    a.dirty++;
    const s = this.db;
    if (!confirmed) {
      s.run(
        "update containers set sync_state='STALE',availability='UNLOADED',dirty_seq=? where id=?",
        a.dirty,
        a.uid,
      );
      return;
    }
    s.tx(() => {
      s.run(
        "update orders set status='REVIEW',version=version+1,updated_ms=? where status in ('WAITING','PICKING','QUEUED','DELIVERING') and id in (select order_id from output_claims where released_ms is null and container_id=? union select l.order_id from order_allocations h join order_lines l on l.id=h.line_id where h.container_id=? and h.state in ('HELD','TAKEN','REVIEW'))",
        this.now(),
        a.uid,
        a.uid,
      );
      s.run(
        "update output_claims set state='REVIEW' where released_ms is null and (container_id=? or order_id in (select id from orders where status='REVIEW'))",
        a.uid,
      );
      s.run(
        "update blockages set resolved_ms=?,breaker='CLOSED',due_ms=null,epoch=epoch+1 where scope='CONTAINER' and scope_key=? and resolved_ms is null",
        this.now(),
        a.uid,
      );
      if (
        s.one(
          "select 1 from reservations where container_id=? union select 1 from output_claims where container_id=? and released_ms is null union select 1 from order_allocations where container_id=? and state in ('HELD','TAKEN','REVIEW')",
          a.uid,
          a.uid,
          a.uid,
        )
      )
        this.safety.stop("REVIEW");
      s.run(
        "update tasks set status='REVIEW' where id in (select task_id from reservations where container_id=?)",
        a.uid,
      );
      s.run(
        "update transfers set phase='REVIEW' where task_id in (select task_id from reservations where container_id=?) and phase not in ('COMPLETED','CANCELLED')",
        a.uid,
      );
      s.run("delete from supply_sources where container_id=?", a.uid);
      s.run(
        "update containers set retired_ms=?,sync_state='STALE',availability='MISSING',dirty_seq=? where id=?",
        this.now(),
        a.dirty,
        a.uid,
      );
      s.run("update warehouses set revision=revision+1");
    });
    this.boxes = this.boxes.filter((x) => x !== a);
  }
  registerSingle(label: string) {
    const a = this.c.warehouse.containers.find((d) => d.id === label);
    check(
      a &&
        a.kind !== "double_chest" &&
        a.role !== "IGNORED" &&
        !this.boxes.some((b) => b.id === label),
    );
    const uid = uuid(),
      generation = this.generation(a.at, label);
    this.db.tx(() => {
      this.db.run(
        "insert into containers(id,warehouse_id,label,generation,x,y,z,kind,role,zone_id,category_id,capacity) values(?,?,?,?,?,?,?,?,?,?,?,27)",
        uid,
        this.c.warehouse.id,
        label,
        generation,
        ...a.at,
        a.kind,
        a.role,
        a.zone ?? null,
        a.category ?? null,
      );
      const priority = this.c.s?.supply.sources.indexOf(label) ?? -1;
      if (priority >= 0)
        this.db.run("insert into supply_sources values(?,?)", uid, priority);
      this.db.run("update warehouses set revision=revision+1");
    });
    this.boxes.push({
      ...a,
      uid,
      generation,
      version: 0,
      dirty: 0,
      last: -1,
      slots: Array(27).fill(null),
      physical: Array(27).fill(null),
      ok: false,
      active: false,
      cool: 0,
      due: 0,
    });
  }
  generation(p: number[], label: string) {
    return (
      1 +
      (this.db.one(
        "select max(generation) n from containers where (x=? and y=? and z=?) or label=?",
        ...p,
        label,
      ).n ?? 0)
    );
  }
  registerDouble(
    label: string,
    primary: import("./config.js").Pos,
    other: import("./config.js").Pos,
  ) {
    const s = this.db,
      c = this.c.warehouse,
      a = c.containers.find((x) => x.id === label);
    check(
      a &&
        a.kind === "double_chest" &&
        a.role !== "IGNORED" &&
        !this.boxes.some((b) => b.id === label) &&
        [String(primary), String(other)].includes(String(a.at)),
    );
    const uid = uuid();
    s.run(
      "insert into containers(id,warehouse_id,label,generation,x,y,z,other_half_json,kind,role,zone_id,category_id,capacity) values(?,?,?,?,?,?,?,?,'double_chest',?,?,?,54)",
      uid,
      c.id,
      label,
      this.generation(primary, label),
      ...primary,
      JSON.stringify(other),
      a.role,
      a.zone ?? null,
      a.category ?? null,
    );
    const index = this.c.s?.supply.sources.indexOf(label) ?? -1;
    if (index >= 0) s.run("insert into supply_sources values(?,?)", uid, index);
    this.boxes.push({
      ...a,
      at: primary,
      other,
      uid,
      generation: this.db.one(
        "select generation from containers where id=?",
        uid,
      ).generation,
      version: 0,
      dirty: 0,
      last: -1,
      slots: Array(54).fill(null),
      physical: Array(54).fill(null),
      ok: false,
      active: false,
      cool: 0,
      due: 0,
    });
  }
  get c() {
    return this.db.c;
  }
  box(id: string) {
    const a = this.boxes.find((b) => b.id === id || b.uid === id);
    check(a, "NOT_FOUND");
    return a;
  }
  stack(
    name: string,
    count: number,
    f: Record<string, any> = {},
    maxStack = 64,
    salt = "",
    version = "sim",
  ): Stack {
    check(Number.isSafeInteger(count) && count > 0 && count <= maxStack);
    const item = classify(
      name,
      f,
      this.c,
      this.items,
      this.revision,
      version,
      salt,
    );
    this.fields.set(item.variantId, f);
    return { ...item, count, maxStack };
  }
  event(a: Box, open: boolean) {
    a.active = open;
    a.dirty++;
    a.ok = false;
    a.cool = this.now() + this.c.timing.playerCooldownMs;
    a.due = this.now() + this.c.timing.lidDebounceMs;
    this.db.run(
      "update containers set dirty_seq=?,sync_state='DIRTY',usage_state=?,cooldown_until_ms=?,dirty_ms=? where id=?",
      a.dirty,
      open ? "PLAYER_ACTIVE" : "COOLDOWN",
      a.cool,
      this.now(),
      a.uid,
    );
  }
  fresh(a: Box) {
    return (
      this.boxes.includes(a) &&
      a.ok &&
      !a.active &&
      this.now() >= a.cool &&
      this.now() - a.last <
        (a.role === "INPUT"
          ? this.c.timing.inputPollMs
          : a.changed !== undefined && this.now() - a.changed < 600000
            ? this.c.timing.hotPollMs
            : this.c.timing.normalPollMs)
    );
  }
  scan(a: Box, seq = a.dirty, task: string | null = null) {
    const s = this.db,
      t = this.now(),
      w = this.c.warehouse.id,
      copy = structuredClone(a.physical);
    if (
      !this.boxes.includes(a) ||
      a.active ||
      a.due > t ||
      seq !== a.dirty ||
      copy.length !== a.slots.length ||
      !this.safety.allows(keys(a), "READ")
    )
      return false;
    const changed = !same(copy, a.slots);
    s.tx(() => {
      check(
        s.one(
          "select id from containers where id=? and generation=? and version=? and dirty_seq=? and retired_ms is null",
          a.uid,
          a.generation,
          a.version,
          seq,
        ),
        "STALE_PLAN",
      );
      s.run("update warehouses set revision=revision+1");
      const rev = s.meta.revision;
      copy.forEach((x, i) => {
        const old = a.slots[i];
        if (x)
          s.run(
            "insert into item_variants values(?,?,?,?,?,?,?,?,?,?) on conflict(id) do update set movable=excluded.movable,recognition=excluded.recognition,logical_id=excluded.logical_id,evaluated_revision=excluded.evaluated_revision,effective_policy=excluded.effective_policy",
            x.variantId,
            x.baseId,
            this.c.sim ? "sim" : process.env.MC_VERSION!,
            x.maxStack,
            x.variantId,
            +x.movable,
            x.recognition,
            x.logicalId,
            x.ruleRevision,
            x.effectivePolicy,
          );
        if (x?.variantId === old?.variantId && x?.count === old?.count) return;
        s.run(
          "delete from container_slots where container_id=? and slot=?",
          a.uid,
          i,
        );
        if (x)
          s.run(
            "insert into container_slots values(?,?,?,?)",
            a.uid,
            i,
            x.variantId,
            x.count,
          );
        s.run(
          "insert into inventory_changes values(null,?,?,?,?,?,?,?,?,?,?,?)",
          w,
          rev,
          a.uid,
          i,
          old?.variantId ?? null,
          old?.count ?? 0,
          x?.variantId ?? null,
          x?.count ?? 0,
          task ? "BOT" : a.last < 0 ? "BASELINE" : "EXTERNAL",
          task,
          t,
        );
      });
      s.run(
        "update containers set version=version+?,sync_state='SYNCED',availability='AVAILABLE',usage_state=?,scanned_ms=?,changed_ms=case when ? then ? else changed_ms end where id=?",
        +changed,
        t < a.cool ? "COOLDOWN" : "IDLE",
        t,
        +changed,
        t,
        a.uid,
      );
    });
    a.version += +changed;
    if (changed) a.changed = t;
    a.last = t;
    a.slots = copy;
    a.ok = true;
    return true;
  }
  survey(signal?: AbortSignal) {
    check(this.c.sim);
    const t = this.now(),
      done: string[] = [],
      failed: string[] = [];
    for (const a of this.boxes) {
      if (signal?.aborted) break;
      (this.scan(a) ? done : failed).push(a.id);
    }
    this.db.run(
      "insert into scan_sessions values(?,?,?,?,?,?)",
      uuid(),
      this.c.warehouse.id,
      t,
      this.now(),
      signal?.aborted ? "CANCELLED" : failed.length ? "PARTIAL" : "COMPLETE",
      JSON.stringify({ done, failed }),
    );
  }
  held(a: Box, i: number) {
    return Number(
      this.db.one(
        "select sum(qty) n from order_allocations where container_id=? and slot=? and state='HELD'",
        a.uid,
        i,
      ).n,
    );
  }
  inventory() {
    const out = new Map<
      string,
      Stack & {
        observed: number;
        available: number;
        reserved: number;
        uncertain: number;
        inTransit: number;
        locations: unknown[];
      }
    >();
    for (const a of this.boxes) {
      if (this.c.s?.supply.sources.includes(a.id)) continue;
      a.slots.forEach((x, i) => {
        if (!x || x.effectivePolicy === "IGNORE") return;
        const v = out.get(x.variantId) ?? {
          ...x,
          observed: 0,
          available: 0,
          reserved: 0,
          uncertain: 0,
          inTransit: 0,
          locations: [] as unknown[],
        };
        v.observed += x.count;
        v.locations.push({
          label: a.id,
          slot: i,
          count: x.count,
          zone: a.zone,
        });
        if (
          !this.fresh(a) ||
          !this.safety.connected ||
          !this.safety.allows(keys(a, i, x), "READ") ||
          x.recognition === "CONFLICT"
        )
          v.uncertain += x.count;
        else if (
          stock(a) &&
          x.movable &&
          this.safety.allows(keys(a, i, x), "WITHDRAW")
        ) {
          const n = Math.min(this.held(a, i), x.count);
          v.reserved += n;
          v.available += x.count - n;
        }
        out.set(x.variantId, v);
      });
    }
    for (const r of this.db.rows(
      "select variant_id,sum(taken-deposited) qty from transfers where taken>deposited and phase!='CANCELLED' group by variant_id",
    )) {
      const v = out.get(r.variant_id);
      if (v) v.inTransit = r.qty;
      else if (this.bag && this.bag.variantId === r.variant_id)
        out.set(r.variant_id, {
          ...this.bag,
          observed: 0,
          available: 0,
          reserved: 0,
          uncertain: 0,
          inTransit: r.qty,
          locations: [],
        });
    }
    return [...out.values()].sort((a, b) =>
      a.variantId.localeCompare(b.variantId),
    );
  }
  coolPair(a: Box, b: Box, x: Stack) {
    if (a === b) return false;
    const rows = this.db.rows(
      "select src,dst,updated_ms from transfers join tasks on task_id=id where variant_id=? and phase='COMPLETED' and updated_ms>=? and ((src=? and dst=?) or (src=? and dst=?)) order by transfers.rowid desc limit 3",
      x.variantId,
      this.now() - 2400000,
      a.uid,
      b.uid,
      b.uid,
      a.uid,
    );
    return (
      rows.length === 3 &&
      rows[0].src === b.uid &&
      rows[1].src === a.uid &&
      rows[2].src === b.uid &&
      rows[0].updated_ms - rows[2].updated_ms <= 600000 &&
      this.now() - rows[0].updated_ms < 1800000
    );
  }
  preview() {
    const boxes = this.boxes.map((a) => ({ ...a, slots: a.slots.slice() }));
    const moves: {
      src: string;
      from: number;
      dst: string;
      to: number;
      baseId: string;
      variantId: string;
      count: number;
      route: string;
      category: string | null;
    }[] = [];
    const deadline = performance.now() + 200;
    let limited = false;
    const unavailable = boxes.filter((a) => !this.fresh(a)).map((a) => a.id);
    const held = new Set(
      this.db
        .rows(
          "select container_id,slot from order_allocations where state='HELD'",
        )
        .map((r) => r.container_id + ":" + r.slot),
    );
    const blocked = this.safety.blocks;
    const options = { boxes, held, blocked, deadline };
    while (true) {
      const m =
        this.plan(false, options) ??
        (this.c.policy.autoCompact ? this.plan(true, options) : undefined);
      if (performance.now() >= deadline || moves.length >= 100) {
        limited = true;
        break;
      }
      if (!m) break;
      const { a, b, i, j, n } = m,
        x = a.slots[i]!,
        d = b.slots[j];
      const assign = b.role === "STORAGE" && !b.category && !!x.category;
      moves.push({
        src: a.id,
        from: i,
        dst: b.id,
        to: j,
        baseId: x.baseId,
        variantId: x.variantId,
        count: n,
        category: x.category,
        route: assign
          ? "assign"
          : a === b
            ? "compact"
            : b.role === "EXCEPTION"
              ? "exception"
              : b.role === "OVERFLOW"
                ? "overflow"
                : a.role === "OVERFLOW"
                  ? "return"
                  : "sort",
      });
      if (assign) b.category = x.category!;
      a.slots[i] = x.count === n ? null : { ...x, count: x.count - n };
      b.slots[j] = { ...x, count: (d?.count ?? 0) + n };
    }
    return {
      moves,
      limited,
      unavailable,
      revision: this.db.meta.revision,
      ruleRevision: this.revision,
    };
  }
  plan(
    compact = false,
    preview?: {
      boxes: Box[];
      held: Set<string>;
      blocked: Safety["blocks"];
      deadline: number;
    },
  ): Move | undefined {
    const boxes = preview?.boxes ?? this.boxes;
    const held = (a: Box, i: number) =>
      preview ? preview.held.has(a.uid + ":" + i) : this.held(a, i);
    const valid = (a: Box) => this.fresh(preview ? this.box(a.uid) : a);
    const rank = ["STORAGE", "INPUT", "OVERFLOW", "MIXED"];
    for (const a of boxes
      .slice()
      .sort(
        (a, b) =>
          rank.indexOf(a.role) - rank.indexOf(b.role) ||
          a.id.localeCompare(b.id),
      )) {
      if (!rank.includes(a.role) || !valid(a)) continue;
      for (const [i, x] of a.slots.entries()) {
        if (
          !x?.movable ||
          (!this.c.sim &&
            (x.recognition !== "VANILLA" || x.effectivePolicy !== "NORMAL")) ||
          held(a, i) ||
          !this.safety.allows(keys(a, i, x), "WITHDRAW", preview?.blocked)
        )
          continue;
        const merge =
          a.role === "MIXED" ||
          (a.role === "STORAGE" && a.category === x.category);
        if (merge && !compact) continue;
        const zone = this.c.warehouse.rules.find(
          (r) => r.id === x.category,
        )?.zone;
        // An occupied, unbound container is not evidence of a wrong category.
        // Leave compatible stock in place without inferring a permanent binding.
        if (a.role === "STORAGE" && !a.category && zone && a.zone === zone)
          continue;
        const choices: { b: Box; j: number; p: number; n: number }[] = [];
        let pendingPriority = Infinity;
        for (const b of boxes) {
          if (preview && performance.now() >= preview.deadline) return;
          if (merge ? b !== a : b === a) continue;
          let priority = 0;
          if (!merge) {
            if (!x.category) {
              if (b.role !== "EXCEPTION" || a.role === "OVERFLOW") continue;
            } else if (
              b.role === "OVERFLOW" &&
              a.role !== "OVERFLOW" &&
              this.c.policy.useOverflow
            )
              priority = 4;
            else if (b.role !== "STORAGE" || b.zone !== zone) continue;
            else if (!b.category) priority = 3;
            else if (b.category !== x.category) continue;
          }
          if (
            !this.safety.allows(
              keys(b, undefined, x),
              "DEPOSIT",
              preview?.blocked,
            )
          )
            continue;
          if (this.coolPair(a, b, x)) continue;
          // An outdated full box may now have room. Only defer lower tiers,
          // leaving equally preferred verified destinations available.
          if (!valid(b)) {
            pendingPriority = Math.min(pendingPriority, priority);
            continue;
          }
          if (priority === 3 && b.slots.some(Boolean)) continue;
          for (const [j, d] of b.slots.entries()) {
            if (d && held(b, j)) continue;
            if (
              (merge && (!d || j >= i)) ||
              !this.safety.allows(keys(b, j, x), "DEPOSIT", preview?.blocked)
            )
              continue;
            const n = Math.min(x.count, capacity(x, d));
            if (n > 0 && (!merge || n === x.count))
              choices.push({
                b,
                j,
                n,
                p:
                  priority ||
                  (!d
                    ? b.slots.some((y) => y?.variantId === x.variantId)
                      ? 1
                      : 2
                    : 0),
              });
          }
        }
        const best = choices.sort(
          (l, r) => l.p - r.p || l.b.id.localeCompare(r.b.id) || l.j - r.j,
        )[0];
        if (best && best.p <= pendingPriority && valid(best.b))
          return {
            a,
            i,
            b: best.b,
            j: best.j,
            n: best.n,
            v: x.variantId,
            av: a.version,
            bv: best.b.version,
          };
      }
    }
  }
  execute(m: Move, allocation?: string, hook?: (phase: string) => void) {
    let { b, j } = m;
    const { a, i, n, v, av, bv } = m,
      s = this.db,
      x = a.slots[i],
      id = uuid(),
      t = this.now(),
      auth = this.safety;
    const allowed = () =>
      this.c.sim &&
      auth.armed &&
      auth.connected &&
      auth.latch === "NONE" &&
      !this.cursor &&
      this.fresh(a) &&
      this.fresh(b) &&
      auth.allows(keys(a, i, x!), "WITHDRAW") &&
      auth.allows(keys(b, j, x!), "DEPOSIT");
    check(
      !this.busy &&
        !this.bag &&
        x?.movable &&
        x.ruleRevision === this.revision &&
        x.variantId === v &&
        a.version === av &&
        b.version === bv &&
        allowed() &&
        same(a.slots, a.physical) &&
        same(b.slots, b.physical),
      "STALE_PLAN",
    );
    check(
      Number.isSafeInteger(n) &&
        n > 0 &&
        n <= x.count &&
        capacity(x, b.slots[j]) >= n &&
        (x.effectivePolicy !== "MOVE_WHOLE_STACK" || n === x.count) &&
        !(a === b && i === j),
    );
    if (allocation)
      check(
        stock(a) &&
          b.role === "OUTPUT" &&
          s.one(
            "select 1 from order_allocations h join order_lines l on l.id=h.line_id join output_claims o on o.order_id=l.order_id where h.id=? and h.state='HELD' and h.container_id=? and h.slot=? and h.qty=? and l.variant_id=? and o.container_id=? and o.released_ms is null",
            allocation,
            a.uid,
            i,
            n,
            v,
            b.uid,
          ),
      );
    else
      check(
        !this.held(a, i) &&
          ["INPUT", "STORAGE", "OVERFLOW", "MIXED"].includes(a.role) &&
          ["STORAGE", "OVERFLOW", "EXCEPTION", "MIXED"].includes(b.role) &&
          (![a.role, b.role].includes("MIXED") || a === b),
      );
    const before = {
      src: snap(a.slots),
      dst: snap(b.slots),
      bag: null,
      ruleRevision: this.revision,
    };
    s.tx(() => {
      s.run(
        "insert into tasks(id,warehouse_id,kind,priority,dedupe_key,config_version,status,payload_json,due_ms,created_ms,updated_ms) values(?,?,?,?,?,?,'RUNNING',?,?,?,?)",
        id,
        this.c.warehouse.id,
        allocation ? "ORDER" : "TRANSFER",
        allocation ? 2 : 3,
        [a.uid, av, i].join("/"),
        this.c.version,
        JSON.stringify(before),
        t,
        t,
        t,
      );
      s.run(
        "insert into transfers values(?,?,?,?,?,?,?,?,?,0,0,'PLANNED',?)",
        id,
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
      for (const uid of [...new Set([a.uid, b.uid])].sort())
        s.run(
          "insert into reservations values(?,?,?)",
          uid,
          id,
          t + this.c.timing.reservationMs,
        );
      if (allocation)
        s.run(
          "update order_allocations set task_id=? where id=?",
          id,
          allocation,
        );
      if (b.role === "STORAGE" && !b.category && x.category)
        s.run(
          "update containers set category_id=? where id=?",
          x.category,
          b.uid,
        );
    });
    this.busy = true;
    try {
      for (const leg of [1, 2]) {
        const take = leg === 1,
          action = take ? "TAKE" : "PUT";
        hook?.("before" + action);
        if (
          !take &&
          !allocation &&
          a !== b &&
          this.bag?.variantId === v &&
          this.bag.count === n &&
          !this.cursor &&
          auth.armed &&
          this.fresh(a) &&
          same(a.slots, a.physical) &&
          !auth.allows(keys(b, j, x), "DEPOSIT")
        ) {
          const alternatives = this.boxes.filter(
            (d) =>
              d !== a &&
              d !== b &&
              this.fresh(d) &&
              same(d.physical, d.slots) &&
              d.role === "STORAGE" &&
              d.category === x.category &&
              !!x.category &&
              auth.allows(keys(d, undefined, x), "DEPOSIT"),
          );
          const alt = alternatives
            .map((d) => ({
              d,
              k: d.slots.findIndex(
                (y, k) =>
                  capacity(x, y) >= n && auth.allows(keys(d, k, x), "DEPOSIT"),
              ),
            }))
            .find((z) => z.k >= 0);
          if (alt) {
            s.tx(() => {
              s.run(
                "insert into reservations values(?,?,?)",
                alt.d.uid,
                id,
                this.now() + this.c.timing.reservationMs,
              );
              s.run(
                "update transfers set dst=?,dst_slot=?,dst_version=?,before_json=? where task_id=?",
                alt.d.uid,
                alt.k,
                alt.d.version,
                JSON.stringify({
                  ...before,
                  original: b.uid,
                  dst: snap(alt.d.slots),
                }),
                id,
              );
              s.run(
                "delete from reservations where task_id=? and container_id=?",
                id,
                b.uid,
              );
            });
            b = alt.d;
            j = alt.k;
          } else if (
            auth.allows(keys(a, i, x), "DEPOSIT") &&
            capacity(x, a.slots[i]) >= n &&
            s.one(
              "select 1 from reservations where container_id=? and task_id=? and expires_ms>?",
              a.uid,
              id,
              this.now(),
            )
          ) {
            s.run(
              "insert into transfer_steps values(?,2,'RETURN',?,null,?,null)",
              id,
              this.now(),
              JSON.stringify({ src: snap(a.slots), bag: this.bag }),
            );
            a.physical[i] = structuredClone(x);
            this.bag = null;
            check(
              JSON.stringify(snap(a.physical)) === JSON.stringify(before.src),
            );
            s.tx(() => {
              check(this.scan(a, a.dirty, id));
              s.run(
                "update transfer_steps set confirmed_ms=?,after_json=? where task_id=? and seq=2",
                this.now(),
                JSON.stringify({ src: snap(a.slots), bag: null }),
                id,
              );
              s.run(
                "update transfers set phase='CANCELLED' where task_id=?",
                id,
              );
              s.run(
                "update tasks set status='FAILED',error_code='RETURNED' where id=?",
                id,
              );
              s.run("delete from reservations where task_id=?", id);
            });
            return;
          }
        }
        const box = take ? a : b,
          idx = take ? i : j;
        check(
          allowed() &&
            same(box.physical, box.slots) &&
            s.one(
              "select 1 from reservations where task_id=? and container_id=? and expires_ms>?",
              id,
              box.uid,
              this.now(),
            ),
          "STALE_PLAN",
        );
        const expected = structuredClone(box.slots),
          qty = (expected[idx]?.count ?? 0) + (take ? -n : n);
        expected[idx] = qty ? { ...x, count: qty } : null;
        s.tx(() => {
          s.run(
            "update transfers set phase=? where task_id=?",
            take ? "WITHDRAWING" : "DEPOSITING",
            id,
          );
          s.run(
            "insert into transfer_steps values(?,?,?,?,null,?,null)",
            id,
            leg,
            action,
            this.now(),
            JSON.stringify({ slots: snap(box.slots), bag: this.bag }),
          );
        });
        check(
          allowed() &&
            (take
              ? !this.bag
              : this.bag?.variantId === v && this.bag.count === n),
        );
        box.physical[idx] = structuredClone(expected[idx]);
        this.bag = take ? { ...x, count: n } : null;
        hook?.("after" + action);
        check(
          !this.cursor &&
            same(box.physical, expected) &&
            (take
              ? this.bag?.count === n && this.bag.variantId === v
              : !this.bag),
          "ACK_UNKNOWN",
        );
        s.tx(() => {
          check(this.scan(box, box.dirty, id));
          s.run(
            "update transfer_steps set confirmed_ms=?,after_json=? where task_id=? and seq=?",
            this.now(),
            JSON.stringify({ slots: snap(box.slots), bag: this.bag }),
            id,
            leg,
          );
          s.run(
            "update transfers set phase=?,taken=?,deposited=? where task_id=?",
            take ? "IN_TRANSIT" : "COMPLETED",
            n,
            take ? 0 : n,
            id,
          );
          if (allocation) {
            s.run(
              "update order_allocations set state=? where id=?",
              take ? "TAKEN" : "DELIVERED",
              allocation,
            );
            if (!take)
              s.run(
                "update order_lines set delivered=delivered+? where id=(select line_id from order_allocations where id=?)",
                n,
                allocation,
              );
          }
          if (!take) {
            s.run(
              "update tasks set status='DONE',updated_ms=? where id=?",
              this.now(),
              id,
            );
            s.run("delete from reservations where task_id=?", id);
          }
        });
      }
      if (b.role === "STORAGE" && !b.category)
        b.category = x.category ?? undefined;
    } catch (e) {
      auth.stop("REVIEW");
      s.run("update tasks set status='REVIEW' where id=?", id);
      s.run("update transfers set phase='REVIEW' where task_id=?", id);
      throw e;
    } finally {
      this.busy = false;
    }
  }
  reconcile(taskId: string) {
    const s = this.db,
      t = s.one(
        "select * from transfers where task_id=? and phase in ('REVIEW','WITHDRAWING','DEPOSITING','IN_TRANSIT','RECOVERING','PLANNED')",
        taskId,
      );
    check(
      t && this.c.sim && !this.busy && !this.cursor && this.safety.connected,
      "NOT_READY",
    );
    const a = this.box(t.src),
      b = this.box(t.dst),
      before = JSON.parse(t.before_json),
      n = t.planned;
    check(
      a !== b &&
        !a.active &&
        !b.active &&
        a.cool <= this.now() &&
        b.cool <= this.now() &&
        this.safety.allows(keys(a), "READ") &&
        this.safety.allows(keys(b), "READ"),
    );
    const step = s.one(
      "select * from transfer_steps where task_id=? order by seq desc",
      taskId,
    );
    const equal = (l: unknown, r: unknown) =>
      JSON.stringify(l) === JSON.stringify(r);
    if (!step) return "CANCEL_ONLY";
    const from = structuredClone(before.src),
      to = structuredClone(before.dst);
    if (
      from[t.src_slot]?.[0] !== t.variant_id ||
      from[t.src_slot][1] < n ||
      (to[t.dst_slot] && to[t.dst_slot][0] !== t.variant_id)
    )
      return "REVIEW";
    from[t.src_slot][1] -= n;
    if (!from[t.src_slot][1]) from[t.src_slot] = null;
    to[t.dst_slot] = [t.variant_id, (to[t.dst_slot]?.[1] ?? 0) + n];
    if (!equal(snap(a.physical), from)) return "REVIEW";
    if (
      step.action === "TAKE" &&
      this.bag &&
      this.bag.variantId === t.variant_id &&
      this.bag.count === n &&
      equal(snap(b.physical), before.dst)
    ) {
      s.tx(() => {
        check(this.scan(a, a.dirty, taskId) && this.scan(b));
        s.run(
          "update transfers set taken=planned,phase='IN_TRANSIT' where task_id=?",
          taskId,
        );
        s.run(
          "update transfer_steps set confirmed_ms=?,after_json=? where task_id=? and action='TAKE'",
          this.now(),
          JSON.stringify({ slots: from, bag: this.bag }),
          taskId,
        );
        s.run(
          "update order_allocations set state='TAKEN' where task_id=?",
          taskId,
        );
      });
      return "PUT_ONLY";
    }
    if (step.action === "PUT" && !this.bag && equal(snap(b.physical), to)) {
      s.tx(() => {
        check(this.scan(a, a.dirty, taskId) && this.scan(b, b.dirty, taskId));
        s.run(
          "update transfers set taken=planned,deposited=planned,phase='COMPLETED' where task_id=?",
          taskId,
        );
        s.run(
          "update transfer_steps set confirmed_ms=?,after_json=? where task_id=? and action='PUT'",
          this.now(),
          JSON.stringify({ slots: to, bag: null }),
          taskId,
        );
        if (
          s.run(
            "update order_allocations set state='DELIVERED' where task_id=? and state='TAKEN'",
            taskId,
          ).changes
        )
          s.run(
            "update order_lines set delivered=delivered+? where id=(select line_id from order_allocations where task_id=?)",
            n,
            taskId,
          );
        s.run("update tasks set status='DONE' where id=?", taskId);
        s.run("delete from reservations where task_id=?", taskId);
      });
      return "COMPLETED";
    }
    return "REVIEW";
  }
  drain() {
    let n = 0;
    for (let m = this.plan(); m; m = this.plan()) {
      check(++n <= 10000);
      this.execute(m);
    }
    return n;
  }
}
