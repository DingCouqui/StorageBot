import { randomUUID as uuid, randomBytes } from "node:crypto";
import { z } from "zod";
import { read, check, digest } from "../config.js";
import { type Stack } from "../items/index.js";
import { World, stock, keys, same, type Box, type Slots } from "../world.js";
export const words = [read("locales/zh-CN.json"), read("locales/en-US.json")];
export const norm = (a: string) => a.toLowerCase().replace(/[ _]/g, "");
export function names(w: World, x: Stack) {
  const [ns, k] = x.baseId.split(":"),
    custom = w.items.find((a) => a.id === x.logicalId);
  return [
    x.baseId,
    k,
    x.logicalId ?? "",
    ...words.map(
      (l, i) =>
        custom?.names[i ? "en-US" : "zh-CN"] ?? l.item[ns]?.[k] ?? x.baseId,
    ),
  ];
}
const channel = z.enum(["WEB", "PUBLIC", "WHISPER", "CONSOLE"]),
  mode = z.enum(["FIXED", "DYNAMIC"]);
export const permissions = z.strictObject({
  channels: z.array(channel.exclude(["CONSOLE"])),
  modes: z.array(mode),
  actions: z.array(z.enum(["QUERY", "ORDER", "CANCEL_OWN"])),
  fixedLabels: z.array(z.string()),
  categories: z.array(z.string()).optional(),
  maxUnits: z.int().positive().optional(),
});
type Via = z.infer<typeof channel>;
const line = z.strictObject({
  variantId: z.string(),
  count: z.int().positive(),
});
export const request = z.strictObject({
  items: z.array(line).min(1),
  mode,
  fixedLabel: z.string().optional(),
});
type Request = z.infer<typeof request>;
export class Orders {
  constructor(public w: World) {}
  get db() {
    return this.w.db;
  }
  get cfg() {
    check(this.w.c.o, "CHANNEL_DISABLED");
    return this.w.c.o;
  }
  player(owner: string, via: Via, action: string, version?: number) {
    check(this.cfg.channels[via], "CHANNEL_DISABLED");
    if (owner === "admin" && ["CONSOLE", "WEB"].includes(via)) return;
    const p = this.db.one(
      "select * from trusted_players where id=? and enabled=1 and (expires_ms is null or expires_ms>?)",
      owner,
      this.w.now(),
    );
    check(p && (!version || version === p.version), "DENIED");
    const rights = permissions.parse(JSON.parse(p.permissions_json));
    check(
      rights.channels.some((a) => a === via) &&
        rights.actions.some((a) => a === action),
      "DENIED",
    );
    return { version: p.version, rights };
  }
  trust(raw: unknown, id = uuid() as string) {
    const p = z
      .strictObject({
        uuid: z.uuid(),
        enabled: z.boolean(),
        permissions,
        expires: z.int().nullable(),
        expectedVersion: z.int().optional(),
      })
      .parse(raw);
    const s = this.db;
    s.tx(() => {
      if (p.expectedVersion !== undefined) {
        check(
          s.run(
            "update trusted_players set enabled=?,permissions_json=?,version=version+1,expires_ms=?,updated_ms=? where id=? and version=? and player_uuid=?",
            +p.enabled,
            JSON.stringify(p.permissions),
            p.expires,
            this.w.now(),
            id,
            p.expectedVersion,
            p.uuid,
          ).changes,
          "STALE_PLAN",
        );
        s.run(
          "update web_grants set revoked_ms=? where player_id=?",
          this.w.now(),
          id,
        );
        for (const o of s.rows(
          "select * from orders where player_id=? and status in ('QUEUED','WAITING','PICKING','DELIVERING')",
          id,
        ))
          this.cancel(o.id, "admin", o.version);
      } else
        s.run(
          "insert into trusted_players values(?,?,?,?,?,1,?,?)",
          id,
          this.w.c.warehouse.id,
          p.uuid,
          +p.enabled,
          JSON.stringify(p.permissions),
          p.expires,
          this.w.now(),
        );
    });
    return id;
  }
  grant(id: string) {
    const p = this.player(id, "WEB", "QUERY")!,
      token = randomBytes(32).toString("base64url"),
      grantId = uuid();
    this.db.run(
      "insert into web_grants values(?,?,?,?,?,null)",
      grantId,
      id,
      p.version,
      digest(token),
      this.w.now() + this.cfg.webGrantTtlMs,
    );
    return { grantId, token };
  }
  resolve(name: string) {
    const candidates = this.w
      .inventory()
      .filter(
        (x) =>
          name === "variant:" + x.variantId ||
          names(this.w, x).some((n) => n && norm(n) === norm(name)),
      );
    check(candidates.length === 1, "AMBIGUOUS");
    return candidates[0];
  }
  parse(text: string, via: Via): Request {
    check(!/[\x00-\x1f;\/]/.test(text));
    const prefix =
      via === "PUBLIC"
        ? this.cfg.publicPrefix + " "
        : via === "CONSOLE"
          ? "order create "
          : "";
    check(text.startsWith(prefix));
    const m =
      /^(?:get|withdraw|取出) (?:"([^"]+)"|([^" ]+)) ([1-9]\d*)(stack|组)?(?: (dynamic|fixed)(?: ([\w.-]+))?)?$/.exec(
        (via === "CONSOLE" ? "get " : "") + text.slice(prefix.length),
      );
    check(m);
    const x = this.resolve(m[1] ?? m[2]);
    return request.parse({
      items: [
        {
          variantId: x.variantId,
          count: Number(m[3]) * (m[4] ? x.maxStack : 1),
        },
      ],
      mode: m[5]?.toUpperCase() ?? this.cfg.defaultMode,
      fixedLabel: m[6],
    });
  }
  checkRequest(raw: unknown, owner: string, via: Via) {
    const p = this.player(owner, via, "ORDER"),
      r = request.parse(raw),
      cfg = this.cfg;
    check(
      r.items.length <= cfg.maxLines && (!p || p.rights.modes.includes(r.mode)),
      "DENIED",
    );
    if (r.mode === "FIXED") {
      r.fixedLabel ??=
        cfg.fixedLabels.length === 1 ? cfg.fixedLabels[0] : undefined;
      check(
        r.fixedLabel &&
          cfg.fixedLabels.includes(r.fixedLabel) &&
          (!p || p.rights.fixedLabels.includes(r.fixedLabel)),
        "DENIED",
      );
    } else check(!r.fixedLabel && cfg.dynamicPool.length);
    const m = new Map<string, number>();
    for (const x of r.items)
      m.set(x.variantId, (m.get(x.variantId) ?? 0) + x.count);
    check(
      [...m.values()].reduce((a, b) => a + b, 0) <=
        Math.min(cfg.maxUnits, p?.rights.maxUnits ?? Infinity),
      "LIMIT",
    );
    r.items = [...m].map(([variantId, count]) => ({ variantId, count }));
    return { r, p };
  }
  allocate(r: Request, categories?: string[]) {
    const w = this.w,
      parts: { a: Box; i: number; n: number; x: Stack }[] = [];
    for (const item of r.items) {
      const all: typeof parts = [];
      for (const a of w.boxes.filter((a) => stock(a) && w.fresh(a)))
        a.slots.forEach((x, i) => {
          if (
            x?.variantId !== item.variantId ||
            (!w.c.sim &&
              (x.recognition !== "VANILLA" ||
                x.effectivePolicy !== "NORMAL" ||
                w.held(a, i) > 0 ||
                this.db.one(
                  "select 1 from reservations where container_id=?",
                  a.uid,
                ))) ||
            !x.movable ||
            (categories && !categories.includes(x.category ?? "")) ||
            !w.safety.allows(keys(a, i, x), "WITHDRAW")
          )
            return;
          const n = x.count - w.held(a, i);
          if (n > 0) all.push({ a, i, n, x });
        });
      if (all[0]?.x.effectivePolicy === "MOVE_WHOLE_STACK") {
        const sums = new Map<number, typeof parts>([[0, []]]);
        for (const part of all)
          for (const [n, chosen] of [...sums])
            if (
              n + part.n <= item.count &&
              !sums.has(n + part.n) &&
              part.n === part.x.count
            )
              sums.set(n + part.n, [...chosen, part]);
        const chosen = sums.get(item.count);
        check(chosen, "INSUFFICIENT");
        parts.push(...chosen);
      } else {
        let left = item.count;
        for (const a of all) {
          const n = Math.min(a.n, left);
          if (n) parts.push({ ...a, n });
          left -= n;
        }
        check(!left, "INSUFFICIENT");
      }
    }
    let slots = parts.length;
    if (!w.c.sim) {
      const packed: typeof parts = [];
      slots = 0;
      let remaining = 0,
        variant = "";
      for (const part of parts) {
        let qty = part.n;
        while (qty > 0) {
          if (!remaining || variant !== part.x.variantId) {
            variant = part.x.variantId;
            remaining = part.x.maxStack;
            slots++;
          }
          const n = Math.min(remaining, qty);
          packed.push({ ...part, n });
          remaining -= n;
          qty -= n;
        }
      }
      parts.splice(0, parts.length, ...packed);
    }
    const labels =
      r.mode === "FIXED"
        ? [r.fixedLabel!]
        : this.cfg.dynamicPool.slice().sort();
    const pool = labels
      .flatMap((l) => w.boxes.filter((a) => a.id === l))
      .filter((b) => b.role === "OUTPUT" && b.slots.length >= slots);
    check(
      pool.length ||
        (!w.c.sim && labels.some((l) => !w.boxes.some((a) => a.id === l))),
      "SPLIT_ORDER",
    );
    const costs = new Map<string, number>();
    if (!w.c.sim && w.resident) {
      for (const a of pool) costs.set(a.uid, w.resident.cost(a));
      if (r.mode === "DYNAMIC")
        pool.sort(
          (a, b) =>
            costs.get(a.uid)! - costs.get(b.uid)! || a.id.localeCompare(b.id),
        );
    }
    const b = pool.find(
      (a) =>
        w.fresh(a) &&
        Number.isFinite(costs.get(a.uid) ?? 0) &&
        !a.slots.some(Boolean) &&
        !this.db.one(
          "select id from output_claims where container_id=? and released_ms is null",
          a.uid,
        ) &&
        parts.every((p) => w.safety.allows(keys(a, undefined, p.x), "DEPOSIT")),
    );
    return { parts, b, slots };
  }
  preview(raw: unknown, owner: string, via: Via) {
    const { p, r } = this.checkRequest(raw, owner, via),
      { b, parts, slots } = this.allocate(r, p?.rights.categories);
    return {
      previewId: digest([
        owner,
        r,
        this.db.meta,
        p?.version,
        b?.uid,
        parts.map((x) => [x.a.uid, x.i, x.n]),
      ]),
      status: b ? "QUEUED" : "WAITING",
      target: b?.id ?? null,
      slots,
      shared: true,
    };
  }
  submit(raw: unknown, owner: string, via: Via, key: string, preview?: string) {
    const s = this.db,
      w = this.w,
      t = w.now();
    return s.tx(() => {
      const { r, p } = this.checkRequest(raw, owner, via),
        hash = digest(r);
      const old = s.one(
        "select * from orders where owner_key=? and request_key=?",
        owner,
        key,
      );
      if (old) {
        check(old.body_digest === hash, "STALE_PLAN");
        return old.id as string;
      }
      check(
        (w.c.sim ||
          (w.resident?.eligible && ["WEB", "CONSOLE"].includes(via))) &&
          w.safety.armed &&
          w.safety.latch === "NONE",
        "NOT_READY",
      );
      if (via === "WEB")
        check(this.preview(r, owner, via).previewId === preview, "STALE_PLAN");
      check(
        s.rows(
          "select id from orders where owner_key=? and created_ms>?",
          owner,
          t - 60000,
        ).length < this.cfg.requestLimitPerMinute &&
          s.rows(
            "select id from orders where owner_key=? and status in ('QUEUED','WAITING','PICKING','DELIVERING','REVIEW')",
            owner,
          ).length < this.cfg.maxOpenOrdersPerOwner,
        "LIMIT",
      );
      const { parts, b } = this.allocate(r, p?.rights.categories),
        id = uuid();
      s.run(
        "insert into orders values(?,?,?,?,?,?,?,?,?,?,?,1,?,?)",
        id,
        w.c.warehouse.id,
        via,
        owner,
        p ? owner : null,
        p?.version ?? null,
        key,
        hash,
        r.mode,
        r.fixedLabel ?? null,
        b ? "QUEUED" : "WAITING",
        t,
        t,
      );
      for (const x of r.items)
        s.run(
          "insert into order_lines values(?,?,?,?,0)",
          uuid(),
          id,
          x.variantId,
          x.count,
        );
      if (b) this.hold(id, b, parts);
      return id;
    });
  }
  hold(
    id: string,
    b: Box,
    parts: { a: Box; i: number; n: number; x: Stack }[],
  ) {
    this.db.run(
      "insert into output_claims values(?,?,?,'RESERVED',?,null)",
      uuid(),
      id,
      b.uid,
      this.w.now(),
    );
    for (const part of parts)
      this.db.run(
        "insert into order_allocations values(?,(select id from order_lines where order_id=? and variant_id=?),?,?,?,?,null,'HELD')",
        uuid(),
        id,
        part.x.variantId,
        part.a.uid,
        part.i,
        part.a.version,
        part.n,
      );
  }
  private notices = new Map<
    string,
    {
      owner: string;
      via: "WHISPER" | "PUBLIC";
      reply: (s: string) => Promise<void>;
      lang: number;
    }
  >();
  async receive(
    via: "WHISPER" | "PUBLIC",
    message: {
      sender: string;
      verified: boolean;
      text: string;
      self?: boolean;
      forwarded?: boolean;
      id?: string;
    },
    privateReply?: (s: string) => Promise<void>,
  ) {
    if (
      !this.w.c.sim ||
      !message.verified ||
      message.forwarded ||
      message.self ||
      !privateReply
    )
      return;
    const prefix = via === "PUBLIC" ? this.cfg.publicPrefix + " " : "";
    if (!message.text.startsWith(prefix) || /[\\;\x00-\x1f]/.test(message.text))
      return;
    const text = message.text.slice(prefix.length),
      lang = /[一-龥]/.test(text) ? 0 : 1;
    const owner = this.db.one(
      "select id from trusted_players where player_uuid=?",
      message.sender,
    )?.id;
    if (!owner) return;
    let answer = "";
    try {
      if (/^(get|withdraw|取出) /.test(text)) {
        const id = this.chat(
          via,
          message.text,
          message.sender,
          true,
          message.id,
        );
        this.notices.set(id, { owner, via, reply: privateReply, lang });
        answer = id + " " + this.get(id).status;
      } else {
        this.player(owner, via, "QUERY");
        const stock = /^(?:stock|查询) (?:"([^"]+)"|([^" ]+))$/.exec(text);
        const orders = /^(?:orders|订单)(?: ([a-f0-9-]+))?$/.exec(text);
        const cancel = /^(?:cancel|取消) ([a-f0-9-]+)$/.exec(text);
        if (stock) {
          const x = this.resolve(stock[1] ?? stock[2]);
          answer =
            x.baseId +
            " " +
            words[lang].inventory.available +
            " " +
            x.available;
        } else if (orders)
          answer =
            this.db
              .rows(
                "select id,status from orders where owner_key=? and (? is null or id=?) order by created_ms desc limit 3",
                owner,
                orders[1] ?? null,
                orders[1] ?? null,
              )
              .map((x) => x.id + " " + x.status)
              .join(" ") || words[lang].ui.empty;
        else if (cancel) {
          this.cancel(cancel[1], owner, this.get(cancel[1]).version, via);
          answer = this.get(cancel[1]).status;
        } else if (["帮助", "help"].includes(text))
          answer =
            'get "Iron Ingot" 5 dynamic · stock · orders · cancel · ' +
            words[lang].orders.warning;
        else return;
      }
    } catch {
      answer = words[lang].orders.denied;
    }
    await privateReply(answer).catch(() => {});
  }
  async notifyReady() {
    for (const [id, n] of this.notices) {
      const o = this.get(id);
      if (
        !["DELIVERED", "FAILED", "CANCELLED", "REVIEW", "PARTIAL"].includes(
          o.status,
        )
      )
        continue;
      this.notices.delete(id);
      try {
        this.player(n.owner, n.via, "ORDER", o.trust_version);
        const box = this.db.one(
          "select label from containers join output_claims on container_id=containers.id where order_id=?",
          id,
        );
        const text =
          o.status === "DELIVERED"
            ? words[n.lang].orders.ready.replace("{box}", box.label)
            : o.status;
        await n.reply(text);
      } catch {
        continue;
      }
    }
  }
  chat(
    via: "PUBLIC" | "WHISPER",
    text: string,
    sender: string,
    verified: boolean,
    messageId?: string,
  ) {
    check(verified && this.w.c.sim, "DENIED");
    const owner = this.db.one(
      "select id from trusted_players where player_uuid=?",
      sender,
    )?.id;
    check(owner, "DENIED");
    const r = this.parse(text, via),
      hash = digest(this.checkRequest(r, owner, via).r);
    const prior = this.db.one(
      "select request_key from orders where owner_key=? and body_digest=? and created_ms>?",
      owner,
      hash,
      this.w.now() - this.cfg.repeatWindowMs,
    );
    return this.submit(
      r,
      owner,
      via,
      messageId ?? prior?.request_key ?? uuid(),
    );
  }
  get(id: string) {
    const o = this.db.one("select * from orders where id=?", id);
    check(o, "NOT_FOUND");
    return o;
  }
  set(id: string, state: string) {
    this.db.run(
      "update orders set status=?,updated_ms=?,version=version+1 where id=?",
      state,
      this.w.now(),
      id,
    );
    if (!this.w.c.sim)
      this.db.run(
        "insert into order_events(order_id,event_key,code,at_ms) values(?,?,?,?)",
        id,
        "status-" + this.get(id).version,
        state,
        this.w.now(),
      );
  }
  cancel(id: string, owner: string, version: number, via: Via = "WEB") {
    const s = this.db,
      o = this.get(id);
    if (owner !== "admin") {
      check(owner === o.owner_key, "DENIED");
      this.player(owner, via, "CANCEL_OWN");
    }
    check(
      o.version === version &&
        ["WAITING", "QUEUED", "PICKING", "DELIVERING"].includes(o.status),
      "STALE_PLAN",
    );
    s.tx(() => {
      if (
        !this.w.c.sim &&
        s.one(
          "select 1 from order_allocations h join order_lines l on l.id=h.line_id join transfers t on t.task_id=h.task_id where l.order_id=? and t.phase not in ('COMPLETED','CANCELLED')",
          id,
        )
      ) {
        this.set(id, "CANCELLING");
        return;
      }
      if (
        s.one(
          "select 1 from order_allocations h join order_lines l on h.line_id=l.id where order_id=? and h.state in ('TAKEN','REVIEW')",
          id,
        )
      ) {
        this.set(id, "REVIEW");
        return;
      }
      s.run(
        "update order_allocations set state='RELEASED' where state='HELD' and line_id in (select id from order_lines where order_id=?)",
        id,
      );
      this.set(
        id,
        s.one("select 1 from order_lines where order_id=? and delivered>0", id)
          ? "PARTIAL"
          : "CANCELLED",
      );
      s.run(
        "update output_claims set state='AWAITING_EMPTY' where order_id=? and released_ms is null",
        id,
      );
    });
  }
  tick(id: string) {
    const w = this.w,
      s = this.db,
      o = this.get(id);
    if (
      !w.safety.armed ||
      (w.c.sim ? w.busy : o.status !== "WAITING") ||
      !["WAITING", "QUEUED", "PICKING", "DELIVERING"].includes(o.status)
    )
      return;
    let p;
    try {
      p = this.player(o.owner_key, o.channel, "ORDER", o.trust_version);
    } catch {
      this.cancel(id, "admin", o.version);
      return;
    }
    if (o.status === "WAITING") {
      if (w.now() - o.created_ms >= this.cfg.waitTimeoutMs) {
        this.set(id, "FAILED");
        return;
      }
      try {
        s.tx(() => {
          const { parts, b } = this.allocate(
            {
              items: s.rows(
                "select variant_id variantId,requested count from order_lines where order_id=?",
                id,
              ) as Request["items"],
              mode: o.mode,
              fixedLabel: o.fixed_label,
            },
            p?.rights.categories,
          );
          if (b) {
            this.hold(id, b, parts);
            this.set(id, "QUEUED");
          }
        });
      } catch (err) {
        if (w.c.sim) this.set(id, "FAILED");
        else if (!(
          err instanceof Error &&
          ["INSUFFICIENT", "SPLIT_ORDER"].includes(err.message)
        ))
          throw err;
      }
      return;
    }
    const b = w.box(
      s.one(
        "select container_id from output_claims where order_id=? and released_ms is null",
        id,
      ).container_id,
    );
    if (!w.fresh(b)) return;
    try {
      const rows = s.rows(
        "select h.*,l.variant_id from order_allocations h join order_lines l on l.id=h.line_id where l.order_id=? order by h.rowid",
        id,
      );
      const expected: Slots = b.slots.map(() => null);
      for (const [i, r] of rows.entries()) {
        if (r.state === "DELIVERED") {
          const x = b.slots[i];
          check(x?.variantId === r.variant_id && x?.count === r.qty);
          expected[i] = x;
        } else check(r.state === "HELD");
      }
      check(same(b.physical, expected) && same(b.slots, expected));
      const j = rows.findIndex((r) => r.state === "HELD");
      if (j < 0) {
        check(
          !w.bag &&
            !w.cursor &&
            w.scan(b) &&
            same(b.slots, expected) &&
            !s.one(
              "select id from order_lines where order_id=? and delivered<>requested",
              id,
            ),
        );
        this.set(id, "DELIVERED");
        s.run(
          "update output_claims set state='AWAITING_EMPTY' where order_id=?",
          id,
        );
        return;
      }
      const h = rows[j],
        a = w.box(h.container_id);
      if (!w.fresh(a)) return;
      this.set(id, "PICKING");
      s.run("update output_claims set state='FILLING' where order_id=?", id);
      w.execute(
        {
          a,
          b,
          i: h.slot,
          j,
          n: h.qty,
          v: h.variant_id,
          av: a.version,
          bv: b.version,
        },
        h.id,
        () => {
          this.player(o.owner_key, o.channel, "ORDER", o.trust_version);
        },
      );
      this.set(id, "DELIVERING");
    } catch {
      this.set(id, "REVIEW");
      s.run("update output_claims set state='REVIEW' where order_id=?", id);
    }
  }
  empty = new Map<string, { at: number; dirty: number; version: number }>();
  release() {
    for (const o of this.db.rows(
      "select * from output_claims where state='AWAITING_EMPTY'",
    )) {
      const b = this.w.boxes.find((a) => a.uid === o.container_id);
      if (!b) continue;
      if (!this.w.fresh(b) || b.slots.some(Boolean)) {
        this.empty.delete(o.id);
        continue;
      }
      const prev = this.empty.get(o.id);
      if (!prev || prev.dirty !== b.dirty || prev.version !== b.version)
        this.empty.set(o.id, {
          at: b.last,
          dirty: b.dirty,
          version: b.version,
        });
      else if (
        b.last > prev.at &&
        (this.w.c.sim || b.last - prev.at >= this.cfg.emptyCooldownMs)
      ) {
        this.db.run(
          "update output_claims set state='RELEASED',released_ms=? where id=?",
          this.w.now(),
          o.id,
        );
        this.empty.delete(o.id);
      }
    }
  }
}
