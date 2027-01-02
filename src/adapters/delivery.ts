import { check } from "../config.js";
import { Orders } from "../requests/index.js";
import {
  stock,
  keys,
  same,
  type Slots,
  type Box,
  type World,
  type Move,
} from "../world.js";

export type Shipment = { order: string; allocation: string };
export class Delivery {
  readonly orders: Orders;
  constructor(private w: World) {
    this.orders = new Orders(w);
  }
  get db() {
    return this.w.db;
  }
  private lines(id: string) {
    const rows = this.db.rows(
      "select h.*,l.variant_id,v.max_stack from order_allocations h join order_lines l on l.id=h.line_id join item_variants v on v.id=l.variant_id where l.order_id=? order by h.rowid",
      id,
    );
    let slot = -1,
      remaining = 0,
      variant = "";
    for (const row of rows) {
      if (!remaining || variant !== row.variant_id) {
        slot++;
        variant = row.variant_id;
        remaining = row.max_stack;
      }
      check(row.qty <= remaining, "ORDER_LAYOUT");
      row.outputSlot = slot;
      remaining -= row.qty;
    }
    return rows;
  }
  private output(id: string) {
    const claim = this.db.one(
      "select container_id from output_claims where order_id=? and released_ms is null and state in ('RESERVED','FILLING')",
      id,
    );
    check(claim, "OUTPUT_CLAIM");
    const b = this.w.box(claim.container_id);
    const o = this.orders.get(id);
    check(
      b.role === "OUTPUT" &&
        (o.mode === "FIXED"
          ? b.id === o.fixed_label && this.orders.cfg.fixedLabels.includes(b.id)
          : this.orders.cfg.dynamicPool.includes(b.id)),
      "OUTPUT_CLAIM",
    );
    return b;
  }
  private expected(id: string, b: Box) {
    const slots: Slots = b.slots.map(() => null);
    for (const h of this.lines(id)) {
      const i = h.outputSlot;
      if (h.state !== "DELIVERED") continue;
      const x = b.slots[i];
      if (!x || x.variantId !== h.variant_id) return false;
      slots[i] = { ...x, count: (slots[i]?.count ?? 0) + h.qty };
    }
    return same(b.slots, slots);
  }
  permitted(id: string) {
    const o = this.orders.get(id);
    if (!["QUEUED", "PICKING", "DELIVERING"].includes(o.status)) return false;
    try {
      this.orders.player(o.owner_key, o.channel, "ORDER", o.trust_version);
      return true;
    } catch {
      return false;
    }
  }
  review(id: string) {
    this.db.tx(() => {
      this.orders.set(id, "REVIEW");
      this.db.run(
        "update output_claims set state='REVIEW' where order_id=? and released_ms is null",
        id,
      );
    });
  }
  plan(id: string): { shipment: Shipment; move: Move } | undefined {
    if (!this.permitted(id)) return;
    const b = this.output(id);
    if (!this.w.fresh(b)) return;
    if (!this.expected(id, b)) {
      this.review(id);
      return;
    }
    const lines = this.lines(id),
      j = lines.findIndex((h) => h.state === "HELD");
    if (j < 0 || lines.some((h) => !["HELD", "DELIVERED"].includes(h.state))) {
      this.review(id);
      return;
    }
    const h = lines[j],
      a = this.w.box(h.container_id),
      i = h.slot,
      x = a.slots[i];
    if (!this.w.fresh(a)) return;
    if (
      !stock(a) ||
      !x?.movable ||
      x.recognition !== "VANILLA" ||
      x.effectivePolicy !== "NORMAL" ||
      x.variantId !== h.variant_id ||
      x.count < this.w.held(a, i) ||
      h.task_id ||
      h.outputSlot >= b.slots.length
    ) {
      this.review(id);
      return;
    }
    if (
      !this.w.safety.allows(keys(a, i, x), "WITHDRAW") ||
      !this.w.safety.allows(keys(b, h.outputSlot, x), "DEPOSIT")
    )
      return;
    return {
      shipment: { order: id, allocation: h.id },
      move: {
        a,
        b,
        i,
        j: h.outputSlot,
        v: h.variant_id,
        n: h.qty,
        av: a.version,
        bv: b.version,
      },
    };
  }
  next() {
    if (!this.w.c.o) return;
    this.orders.release();
    for (const o of this.db.rows(
      "select id,status,version from orders where status in ('QUEUED','WAITING','PICKING','DELIVERING') order by updated_ms,created_ms,rowid",
    )) {
      if (o.status === "WAITING") {
        this.orders.tick(o.id);
        continue;
      }
      if (!this.permitted(o.id)) {
        this.orders.cancel(o.id, "admin", o.version);
        continue;
      }
      const candidate = this.plan(o.id);
      if (candidate) return candidate;
    }
  }
  matches(
    link: Shipment,
    task: string,
    a: Box,
    b: Box,
    i: number,
    j: number,
    v: string,
    n: number,
  ) {
    const h = this.lines(link.order).find(
      (row) => row.id === link.allocation && row.outputSlot === j,
    );
    return (
      !!h &&
      h.id === link.allocation &&
      h.task_id === task &&
      h.container_id === a.uid &&
      h.slot === i &&
      h.qty === n &&
      h.variant_id === v &&
      ["HELD", "TAKEN"].includes(h.state) &&
      this.output(link.order) === b
    );
  }
  attach(link: Shipment, task: string) {
    check(
      this.permitted(link.order) &&
        this.db.run(
          "update order_allocations set task_id=? where id=? and state='HELD' and task_id is null",
          task,
          link.allocation,
        ).changes === 1,
      "ORDER_CHANGED",
    );
    this.orders.set(link.order, "PICKING");
    this.db.run(
      "update output_claims set state='FILLING' where order_id=? and released_ms is null",
      link.order,
    );
  }
  taken(link: Shipment, task: string) {
    check(
      this.db.run(
        "update order_allocations set state='TAKEN' where id=? and task_id=? and state in ('HELD','TAKEN')",
        link.allocation,
        task,
      ).changes === 1,
      "ORDER_CHANGED",
    );
    if (this.orders.get(link.order).status === "PICKING")
      this.orders.set(link.order, "DELIVERING");
  }
  finish(link: Shipment, task: string, done: boolean, returned: boolean) {
    const s = this.db,
      id = link.order;
    const h = s.one(
      "select * from order_allocations where id=? and task_id=?",
      link.allocation,
      task,
    );
    check(h && ["TAKEN", "HELD"].includes(h.state), "ORDER_CHANGED");
    if (done) {
      check(h.state === "TAKEN", "ORDER_CHANGED");
      s.run("update order_allocations set state='DELIVERED' where id=?", h.id);
      check(
        s.run(
          "update order_lines set delivered=delivered+? where id=? and order_id=?",
          h.qty,
          h.line_id,
          id,
        ).changes === 1,
        "ORDER_CHANGED",
      );
      check(this.expected(id, this.output(id)), "OUTPUT_CHANGED");
      if (
        !s.one(
          "select 1 from order_lines where order_id=? and requested<>delivered",
          id,
        )
      ) {
        this.orders.set(id, "DELIVERED");
        s.run(
          "update output_claims set state='AWAITING_EMPTY' where order_id=? and released_ms is null",
          id,
        );
        return;
      }
      if (this.permitted(id)) {
        this.orders.set(id, "DELIVERING");
        return;
      }
    } else if (!returned && this.permitted(id)) {
      s.run("update order_allocations set task_id=null where id=?", h.id);
      this.orders.set(id, "QUEUED");
      return;
    } else
      s.run(
        "update order_allocations set state=? where id=?",
        returned ? "RETURNED" : "RELEASED",
        h.id,
      );
    s.run(
      "update order_allocations set state='RELEASED' where state='HELD' and line_id in(select id from order_lines where order_id=?)",
      id,
    );
    this.orders.set(
      id,
      s.one("select 1 from order_lines where order_id=? and delivered>0", id)
        ? "PARTIAL"
        : "CANCELLED",
    );
    s.run(
      "update output_claims set state='AWAITING_EMPTY' where order_id=? and released_ms is null",
      id,
    );
  }
  manual(link: Shipment) {
    const id = link.order;
    this.db.run(
      "update order_allocations set state='RELEASED' where state in ('HELD','TAKEN','REVIEW') and line_id in(select id from order_lines where order_id=?)",
      id,
    );
    this.orders.set(
      id,
      this.db.one(
        "select 1 from order_lines where order_id=? and delivered>0",
        id,
      )
        ? "PARTIAL"
        : "FAILED",
    );
    this.db.run(
      "update output_claims set state='AWAITING_EMPTY' where order_id=? and released_ms is null",
      id,
    );
  }
}
