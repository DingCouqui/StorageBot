import { Queue } from "./queue.js";
import express from "express";
import { createServer } from "node:http";
import { timingSafeEqual, randomUUID as uuid } from "node:crypto";
import { Server } from "socket.io";
import { z } from "zod";
import { check, digest, config } from "./config.js";
import { World } from "./world.js";
import { Orders, names, norm, words } from "./requests/index.js";
import { Survival } from "./survival/index.js";
import { registry, classify, type Registry } from "./items/index.js";
export function locale(header = "", fallback = "zh-CN") {
  for (const l of header
    .split(",")
    .map((x) => x.trim().split(";q="))
    .map(([tag, q]) => ({ tag, q: Number(q ?? 1) }))
    .filter((x) => x.q > 0)
    .sort((a, b) => b.q - a.q)) {
    if (/^en(-|$)/i.test(l.tag)) return "en-US";
    if (/^zh(-|$)/i.test(l.tag)) return "zh-CN";
  }
  return fallback === "en-US" ? "en-US" : "zh-CN";
}
export class App {
  orders: Orders;
  life: Survival;
  server = createServer();
  io: Server;
  queue: Queue;
  running = false;
  private lastLife = "";
  private liveRevision = -1;
  private orderRevision = -1;
  notify = () => {};
  constructor(
    public w: World,
    public env: NodeJS.ProcessEnv = {},
  ) {
    this.queue = new Queue(w);
    const s = w.db,
      g = w.safety,
      c = w.c,
      o = (this.orders = new Orders(w)),
      life = (this.life = new Survival(w)),
      app = express(),
      admin = env.STORAGEBOT_ADMIN_TOKEN;
    const origin = (value?: string) =>
      !value ||
      ["127.0.0.1", "localhost"].some(
        (h) =>
          value === "http://" + h + ":" + (env.STORAGEBOT_WEB_PORT ?? 3100),
      );
    const ownerOf = (token: string) => {
      if (!token) return "";
      if (
        admin &&
        timingSafeEqual(Buffer.from(digest(token)), Buffer.from(digest(admin)))
      )
        return "admin";
      return (
        s.one(
          "select p.id from trusted_players p join web_grants g on p.id=g.player_id where p.enabled=1 and p.version=g.player_version and g.revoked_ms is null and g.token_digest=? and g.expires_ms>? and (p.expires_ms is null or p.expires_ms>?)",
          digest(token),
          w.now(),
          w.now(),
        )?.id ?? ""
      );
    };
    this.server.on("request", app);
    const io = (this.io = new Server(this.server, {
      allowRequest: (req, cb) => cb(null, origin(req.headers.origin)),
    }));
    io.use((socket, next) => {
      socket.data.owner = ownerOf(String(socket.handshake.auth.token ?? ""));
      socket.data.lastOrderEvent = s.one(
        "select coalesce(max(id),0) as n from order_events",
      ).n;
      next();
    });
    this.notify = () => {
      const meta = s.meta;
      io.emit("inventory:changed", {
        warehouseId: meta.id,
        revision: meta.revision,
        atMs: w.now(),
      });
      for (const socket of io.sockets.sockets.values()) {
        const owner = socket.data.owner;
        if (!owner) continue;
        if (owner !== ownerOf(String(socket.handshake.auth.token ?? ""))) {
          socket.disconnect();
          continue;
        }
        if (owner !== "admin") {
          try {
            o.player(owner, "WEB", "QUERY");
          } catch {
            socket.disconnect();
            continue;
          }
        }
        socket.emit("order:updated", { revision: meta.revision });
        for (const event of s.rows(
          "select e.id,e.order_id,e.code,c.label from order_events e join orders r on r.id=e.order_id left join output_claims a on a.order_id=r.id left join containers c on c.id=a.container_id where e.id>? and (? or r.owner_key=?) order by e.id",
          socket.data.lastOrderEvent,
          +(owner === "admin"),
          owner,
        )) {
          socket.data.lastOrderEvent = event.id;
          if (event.code === "DELIVERED" && event.label)
            socket.emit("order:ready", {
              id: event.order_id,
              box: event.label,
            });
          if (event.code === "REVIEW")
            socket.emit("order:blocked", { id: event.order_id });
        }
        if (owner === "admin") {
          if (
            this.life.status.phase &&
            socket.data.deathPhase !==
              this.life.epoch + ":" + this.life.status.phase
          ) {
            socket.data.deathPhase =
              this.life.epoch + ":" + this.life.status.phase;
            socket.emit("death:changed", {
              epoch: this.life.epoch,
              phase: this.life.status.phase,
            });
          }
          const low =
            !!c.s && (this.life.reserve?.count ?? 0) < c.s.supply.reserveBelow;
          if (low && !socket.data.low)
            socket.emit("supply:low", {
              reserve: this.life.reserve?.count ?? 0,
            });
          socket.data.low = low;
          for (const key of [
            "health:changed",
            "survival:updated",
            "blockage:updated",
            "trust:changed",
            "customItems:changed",
          ])
            socket.emit(key, { revision: meta.revision });
        }
      }
    };
    let configDraft = "";
    const limits = new Map<string, { n: number; t: number }>(),
      drafts = new Map<
        string,
        {
          items: Registry;
          rev: number;
          at: number;
          config: string;
          rules: number;
        }
      >();
    app.disable("x-powered-by");
    app.use((req, res, next) => {
      res.set("X-Content-Type-Options", "nosniff");
      res.set("X-Frame-Options", "DENY");
      if (!origin(req.headers.origin)) {
        res.sendStatus(403);
        return;
      }
      const k = req.ip ?? "",
        l = limits.get(k);
      if (!l || w.now() - l.t >= 60000) limits.set(k, { t: w.now(), n: 1 });
      else if (++l.n > 600) {
        res.sendStatus(429);
        return;
      }
      next();
    });
    app.use(express.static("dist/web"));
    app.use("/api/v1", express.json({ limit: "1mb" }), (req, res) => {
      const lang = locale(
          req.get("Accept-Language"),
          env.STORAGEBOT_DEFAULT_LOCALE,
        ),
        zh = lang === "zh-CN";
      res.set("Content-Language", lang);
      res.vary("Accept-Language");
      res.set("Cache-Control", "no-store");
      const q = req.query,
        b = req.body ?? {},
        [root, id, sub, last, ...extra] = req.path.slice(1).split("/"),
        post = req.method !== "GET";
      const owner = ownerOf(
          req.get("Authorization")?.match(/^Bearer (.+)$/)?.[1] ?? "",
        ),
        adminUser = owner === "admin";
      const meta = s.meta,
        ctx = {
          revision: meta.revision,
          observedAt: w.now(),
          coverage: {
            total: new Set([
              ...c.warehouse.containers
                .filter((a) => a.role !== "IGNORED")
                .map((a) => a.id),
              ...w.boxes.map((a) => a.id),
            ]).size,
            verified: w.boxes.filter((a) => w.fresh(a)).length,
          },
          health:
            !c.sim &&
            g.latch === "NONE" &&
            (life.danger || life.food <= 6 || life.block === "FOOD_REQUIRED")
              ? "RESTRICTED"
              : g.health,
        };
      const send = (data: unknown, status = 200) =>
        res.status(status).json({ ...ctx, data });
      const list = (rows: any[]) => {
        const page = z.coerce
            .number()
            .int()
            .positive()
            .parse(q.page ?? 1),
          limit = z.coerce
            .number()
            .int()
            .min(1)
            .max(200)
            .parse(q.limit ?? 50);
        const filtered = rows.filter((row) =>
          [
            "zone",
            "role",
            "category",
            "state",
            "scope",
            "operation",
            "severity",
            "breaker",
            "baseId",
            "recognition",
            "status",
          ].every(
            (k) =>
              !q[k] ||
              String(row[k]) === q[k] ||
              (k === "zone" &&
                row.locations?.some((l: any) => l.zone === q[k])),
          ),
        );
        return res.json({
          ...ctx,
          data: filtered.slice((page - 1) * limit, page * limit),
          page,
          total: filtered.length,
        });
      };
      const detail = (x: unknown) => {
        check(x, "NOT_FOUND");
        return send(x);
      };
      const recheckState = (r: Record<string, unknown>) => {
        if (r.breaker === "CLOSED") return "CLOSED";
        if (r.policy === "ON_CHANGE" || r.policy === "MANUAL") return r.policy;
        if (r.breaker !== "OPEN" || g.busy || w.busy) return "BUSY";
        if (!g.connected || g.latch !== "NONE") return "PAUSED";
        const target = w.boxes.find((a) => a.uid === r.scope_key);
        if (
          !target ||
          r.scope !== "CONTAINER" ||
          r.due_ms == null ||
          !(c.sim
            ? r.reason_code === "OPEN_TIMEOUT" && r.operation === "OPEN"
            : r.operation === "TRANSFER" && r.policy === "AUTO")
        )
          return "AUTOMATIC";
        if (
          target.active ||
          Math.max(target.cool, target.due, Number(r.due_ms)) > w.now()
        )
          return "COOLDOWN";
        return "READY";
      };
      const pub = [
        "overview",
        "status",
        "inventory",
        "containers",
        "zones",
        "categories",
        "tasks",
      ];
      try {
        check(!extra.length);
        if (["orders", "delivery-points"].includes(root)) {
          check(owner, "UNAUTHORIZED");
          if (!adminUser) o.player(owner, "WEB", "QUERY");
        } else if (post || !pub.includes(root))
          check(adminUser, "UNAUTHORIZED");
        if (owner && !adminUser && pub.includes(root))
          o.player(owner, "WEB", "QUERY");
        if (!post) {
          switch (root) {
            case "status":
              return send({
                ...ctx,
                mode: c.mode,
                connected: g.connected,
                position: c.sim ? c.warehouse.home : life.position,
                armed: g.armed,
                orderWeb: !!c.o?.channels.WEB,
                liveReady: adminUser && !!w.resident?.ready(),
                resumeDeathOption:
                  adminUser &&
                  c.mode === "live" &&
                  !!c.s?.death.resumeAfterVerifiedDeath,
                liveEligible: adminUser && !!w.resident?.eligible,
                authPolicy: c.r.authorization,
                latch: g.latch,
                warehouseId: meta.id,
                configVersion: c.version,
                ruleRevision: w.revision,
                defaultLocale: env.STORAGEBOT_DEFAULT_LOCALE ?? "zh-CN",
                blocked: g.blocks.length,
                pending: s.rows("select id from tasks where status='REVIEW'")
                  .length,
                queue: this.queue.length,
                canScan: adminUser,
                survey:
                  !c.sim && adminUser
                    ? (() => {
                        const row = s.one(
                          "select * from scan_sessions order by started_ms desc,rowid desc limit 1",
                        );
                        return row
                          ? {
                              id: row.id,
                              state: row.state,
                              started: row.started_ms,
                              finished: row.finished_ms,
                              ...JSON.parse(row.coverage_json),
                            }
                          : null;
                      })()
                    : undefined,
                chat: c.sim ? "SIM" : "DISABLED",
              });
            case "inventory":
            case "custom-items": {
              if (root === "custom-items" && id === "rules")
                return send({
                  items: w.items,
                  categories: c.warehouse.rules.map((r) => r.id),
                  ruleRevision: w.revision,
                  history: s
                    .rows(
                      "select revision,rules_json from rule_history order by revision desc limit 20",
                    )
                    .map((r) => ({
                      revision: r.revision,
                      items: JSON.parse(r.rules_json),
                    })),
                });
              const rows = w.inventory().map((x) => ({
                ...x,
                names: names(w, x),
                policy: x.effectivePolicy,
                variantCount: 1,
                state: x.uncertain ? "STALE" : "SYNCED",
              }));
              if (root === "custom-items")
                for (const x of rows) {
                  const f = w.fields.get(x.variantId) ?? {};
                  const safe: Record<string, unknown> = {};
                  if (Number.isSafeInteger(f.customModelData))
                    safe.customModelData = f.customModelData;
                  if (
                    c.sim &&
                    typeof f.customData?.["demo:item_id"] === "string" &&
                    /^[a-z_]{1,48}$/.test(f.customData["demo:item_id"])
                  )
                    safe.customData = {
                      "demo:item_id": f.customData["demo:item_id"],
                    };
                  Object.assign(x, { safe });
                }
              if (root === "inventory" && id)
                return detail(rows.find((x) => x.variantId === id));
              if (root === "inventory" && q.expand !== "variant") {
                const grouped = new Map<
                  string,
                  (typeof rows)[number] & { variants: string[] }
                >();
                for (const row of rows) {
                  const key =
                    row.logicalId ??
                    (row.recognition === "VANILLA"
                      ? row.baseId
                      : row.variantId);
                  const prior = grouped.get(key);
                  if (!prior)
                    grouped.set(key, {
                      ...row,
                      locations: [...row.locations],
                      variants: [row.variantId],
                    });
                  else {
                    for (const k of [
                      "observed",
                      "available",
                      "uncertain",
                      "reserved",
                      "inTransit",
                      "variantCount",
                    ] as const)
                      prior[k] += row[k];
                    prior.variants.push(row.variantId);
                    prior.locations.push(...row.locations);
                  }
                }
                rows.splice(0, rows.length, ...grouped.values());
              }
              return list(
                rows.filter(
                  (x) =>
                    (root === "inventory" ||
                      (id === "unknown"
                        ? [
                            "CONFLICT",
                            "UNKNOWN",
                            "UNPARSEABLE",
                            "PENDING",
                          ].includes(x.recognition)
                        : x.recognition !== "VANILLA")) &&
                    x.names.some((n) =>
                      norm(n).includes(norm(String(q.q ?? ""))),
                    ),
                ),
              );
            }
            case "overview":
            case "containers": {
              const rows = w.boxes.map((a) => ({
                id: a.uid,
                label: a.id,
                role: c.s?.supply.sources.includes(a.id) ? "SUPPLY" : a.role,
                zone: a.zone,
                at: a.at,
                otherHalf: a.other,
                category: a.category,
                state: w.fresh(a) ? "SYNCED" : a.active ? "DIRTY" : "STALE",
                version: a.version,
                capacity: a.slots.length,
                scanned: a.last,
                slots: id ? a.slots : undefined,
                used: a.slots.filter(Boolean).length,
              }));
              if (root === "overview") {
                const totals = {
                  observed: 0,
                  available: 0,
                  uncertain: 0,
                  reserved: 0,
                  inTransit: 0,
                };
                for (const item of w.inventory())
                  for (const key of Object.keys(
                    totals,
                  ) as (keyof typeof totals)[])
                    totals[key] += item[key];
                return send({
                  totals,
                  boxes: rows.map(({ id, label, role, at, state }) => ({
                    id,
                    label,
                    role,
                    at,
                    state,
                  })),
                });
              }
              return id ? detail(rows.find((a) => a.id === id)) : list(rows);
            }
            case "zones":
              return list(c.warehouse.zones);
            case "categories":
              return list(c.warehouse.rules);
            case "tasks": {
              const rows = s.rows(
                "select id,kind,status,created_ms,error_code,phase,planned,taken,deposited from tasks left join transfers on task_id=id order by created_ms desc",
              );
              if (id && adminUser) {
                const row = rows.find((x) => x.id === id);
                if (row?.phase) {
                  const transfer = s.one(
                    "select a.label as source, t.src_slot+1 as sourceSlot, b.label as destination,t.dst_slot+1 as destinationSlot, v.registry_name as item, j.recovery_state as recovery from transfers t join tasks j on j.id=t.task_id join containers a on t.src=a.id join containers b on t.dst=b.id join item_variants v on v.id=t.variant_id where t.task_id=?",
                    id,
                  );
                  const steps = s.rows(
                    "select action,count(*) as intents,count(confirmed_ms) as confirmed from transfer_steps where task_id=? group by action order by min(seq)",
                    id,
                  );
                  const resolution = s.one(
                    "select json_extract(payload_json,'$.resolution.reason') as reason from tasks where id=?",
                    id,
                  )?.reason;
                  const reviewCheck =
                    row.status === "REVIEW"
                      ? s.one(
                          "select json_extract(payload_json,'$.lastReview') as result from tasks where id=?",
                          id,
                        )?.result
                      : undefined;
                  return detail({
                    ...row,
                    transfer,
                    steps,
                    resolution,
                    reviewCheck,
                  });
                }
              }
              return id ? detail(rows.find((x) => x.id === id)) : list(rows);
            }
            case "blockages": {
              const labels = new Map(w.boxes.map((a) => [a.uid, a.id]));
              const describe = (r: Record<string, any>) => ({
                id: r.id,
                scope: r.scope,
                operation: r.operation,
                reason_code: r.reason_code,
                target: labels.get(r.scope_key) ?? r.scope_key,
                severity: r.severity,
                confidence: r.confidence,
                policy: r.policy,
                breaker: r.breaker,
                first_ms: r.first_ms,
                last_ms: r.last_ms,
                due_ms: r.due_ms,
                resolved_ms: r.resolved_ms,
                failures: r.failures,
                successes: r.successes,
                epoch: r.epoch,
                threshold: c.r.successThreshold,
                recheck: recheckState(r),
              });
              if (id) {
                const row = s.one("select * from blockages where id=?", id);
                check(row, "NOT_FOUND");
                return send({
                  ...describe(row),
                  history: s.rows(
                    "select event,at_ms from blockage_history where blockage_id=? order by at_ms desc,id desc limit 50",
                    id,
                  ),
                });
              }
              const rows =
                q.breaker === "CLOSED"
                  ? s.rows(
                      "select * from blockages where resolved_ms is not null order by resolved_ms desc,id",
                    )
                  : g.blocks.sort(
                      (a, b) =>
                        b.severity - a.severity ||
                        b.last_ms - a.last_ms ||
                        a.id.localeCompare(b.id),
                    );
              return list(rows.map(describe));
            }
            case "survival":
              return id === "deaths"
                ? list(
                    s.rows(
                      `select epoch,died_ms,phase,reason,
                      json_extract(after_json,'$.recovery.outcome') as outcome,
                      json_extract(after_json,'$.recovery.quantity') as quantity,
                      json_extract(after_json,'$.recovery.slot') as cargoSlot,
                      coalesce((select sum(json_extract(value,'$.qty')) from json_each(death_cases.after_json,'$.changes')
                        where json_extract(value,'$.state')='UNACCOUNTED'),json_extract(after_json,'$.unaccounted')) as missing
                      from death_cases order by epoch desc`,
                    ),
                  )
                : send({
                    ...life.status,
                    ...(!c.sim && life.sampledAt === null
                      ? { food: null, hp: null, observedAt: null }
                      : {}),
                  });
            case "trusted-players": {
              if (id === "options")
                return send({
                  fixedLabels: c.o?.fixedLabels ?? [],
                  categories: c.warehouse.rules.map((r) => r.id),
                  maxUnits: c.o?.maxUnits,
                  web: !!c.o?.channels.WEB,
                });
              check(!id, "NOT_FOUND");
              const search = z
                .string()
                .trim()
                .max(36)
                .parse(q.q ?? "");
              return list(
                s
                  .rows(
                    "select id,player_uuid,enabled,expires_ms,version,permissions_json from trusted_players where instr(lower(player_uuid),lower(?))>0 order by player_uuid",
                    search,
                  )
                  .map((x) => {
                    const rights = JSON.parse(x.permissions_json);
                    const expired =
                      x.expires_ms !== null && x.expires_ms <= w.now();
                    const canGrant = !!(
                      x.enabled &&
                      !expired &&
                      c.o?.channels.WEB &&
                      rights.channels.includes("WEB") &&
                      rights.actions.includes("QUERY")
                    );
                    return {
                      ...x,
                      expired,
                      canGrant,
                      grants: s.rows(
                        "select id,expires_ms from web_grants where player_id=? and player_version=? and revoked_ms is null and expires_ms>? order by expires_ms",
                        x.id,
                        x.version,
                        w.now(),
                      ),
                    };
                  }),
              );
            }
            case "delivery-points": {
              const p = o.player(owner, "WEB", "QUERY");
              return send({
                modes: (p?.rights.modes ?? ["FIXED", "DYNAMIC"]).filter(
                  (mode) =>
                    mode === "FIXED"
                      ? o.cfg.fixedLabels.some(
                          (l) => !p || p.rights.fixedLabels.includes(l),
                        )
                      : o.cfg.dynamicPool.length > 0,
                ),
                fixedLabels: o.cfg.fixedLabels.filter(
                  (l) => !p || p.rights.fixedLabels.includes(l),
                ),
              });
            }
            case "orders": {
              const rows = s
                .rows(
                  "select id,status,version,mode,created_ms from orders where owner_key=? or ? order by created_ms desc",
                  owner,
                  +adminUser,
                )
                .map((a) => ({
                  ...a,
                  id: a.id,
                  target: s.one(
                    "select label from output_claims join containers on container_id=containers.id where order_id=?",
                    a.id,
                  )?.label,
                  lines: s.rows(
                    "select l.variant_id,v.registry_name as baseId,requested,delivered,requested-delivered remaining,(select coalesce(sum(qty),0) from order_allocations where line_id=l.id and state='HELD') reserved,(select coalesce(sum(qty),0) from order_allocations where line_id=l.id and state='TAKEN') inTransit from order_lines l join item_variants v on v.id=l.variant_id where order_id=? order by l.rowid",
                    a.id,
                  ),
                }));
              return id ? detail(rows.find((x) => x.id === id)) : list(rows);
            }
            default:
              throw Error("NOT_FOUND");
          }
        }
        const key = z
            .string()
            .min(1)
            .max(150)
            .parse(req.get("Idempotency-Key")),
          cache = digest([owner, key]),
          hash = digest([req.method, req.path, b]);
        const old = s.one(
          "select * from command_keys where command_key=?",
          cache,
        );
        if (old) {
          check(old.body_digest === hash, "STALE_PLAN");
          const result = JSON.parse(old.result_json);
          return send(result.data, result.status);
        }
        check(
          req.method === "POST" ||
            (root === "trusted-players" &&
              ["PATCH", "DELETE"].includes(req.method)),
        );
        let status = 200;
        const enqueue = (...args: Parameters<Queue["add"]>) => {
          status = 202;
          return { queued: true, id: this.queue.add(...args) };
        };
        const mutate = (): any => {
          if (root === "orders") {
            if (id === "preview") return o.preview(b, owner, "WEB");
            if (!id) {
              const { previewId, ...raw } = b;
              status = 202;
              const orderId = o.submit(raw, owner, "WEB", key, previewId);
              const { version, status: state } = o.get(orderId);
              return { id: orderId, version, status: state };
            }
            check(sub === "cancel");
            o.cancel(id, owner, b.expectedVersion);
            return { id };
          }
          if (root === "trusted-players") {
            if (sub === "grants") {
              if (req.method === "DELETE") {
                check(
                  s.run(
                    "update web_grants set revoked_ms=? where player_id=? and id=?",
                    w.now(),
                    id,
                    last,
                  ).changes,
                );
                return { revoked: true };
              }
              check(req.method === "POST");
              if (b.expectedVersion !== undefined)
                check(
                  s.one(
                    "select 1 from trusted_players where id=? and version=?",
                    id,
                    b.expectedVersion,
                  ),
                  "STALE_PLAN",
                );
              return o.grant(id);
            }
            check(
              !sub &&
                !last &&
                (id
                  ? ["PATCH", "DELETE"].includes(req.method)
                  : req.method === "POST"),
            );
            if (id) {
              check(b.expectedVersion, "STALE_PLAN");
              if (req.method === "DELETE") {
                const p = s.one("select * from trusted_players where id=?", id);
                check(p, "NOT_FOUND");
                return {
                  id: o.trust(
                    {
                      uuid: p.player_uuid,
                      enabled: false,
                      expires: null,
                      permissions: JSON.parse(p.permissions_json),
                      expectedVersion: b.expectedVersion,
                    },
                    id,
                  ),
                };
              }
            }
            return { id: o.trust(b, id) };
          }
          if (root === "control") {
            if (id === "pause" || id === "stop") {
              w.manual = undefined;
              g.stop(
                g.latch === "REVIEW"
                  ? "REVIEW"
                  : id === "pause"
                    ? "PAUSE"
                    : "STOP",
              );

              life.foodOnly = false;
            } else if (id === "resume") {
              check(["PAUSE", "STOP"].includes(g.latch), "STALE_PLAN");
              g.stop();
            } else if (id === "arm") {
              check(
                (c.sim || w.resident?.ready()) &&
                  g.latch === "NONE" &&
                  (!c.sim || !w.bag) &&
                  !w.cursor &&
                  (!c.sim || ctx.coverage.total === ctx.coverage.verified) &&
                  b.warehouseId === meta.id &&
                  b.configVersion === c.version,
                "NOT_READY",
              );
              if (c.sim) g.arm();
              else w.resident!.arm(b.resumeAfterVerifiedDeath === true);
            } else if (id === "settle" && c.mode === "live") {
              check(
                b.confirm === true &&
                  typeof b.task === "string" &&
                  typeof b.reason === "string",
              );
              w.recheckTransfer({ task: b.task, reason: b.reason });
              status = 202;
              return { queued: true, id: b.task };
            } else if (id === "recheck" && c.mode === "live") {
              w.recheckTransfer();
              return enqueue("SCAN");
            } else if (id === "recheck" && c.sim) {
              if (g.latch === "REVIEW") {
                const results = s
                  .rows(
                    "select id from tasks where status in ('REVIEW','RUNNING') and kind in ('ORDER','TRANSFER')",
                  )
                  .map((t) => ({ id: t.id, result: w.reconcile(t.id) }));
                return { results, latch: g.latch };
              }
              return enqueue("RESCAN");
            } else throw Error("INVALID");
            return { latch: g.latch, armed: g.armed };
          }
          if (root === "scan") {
            if (!c.sim && id && sub === "cancel" && !last) {
              check(
                s.run(
                  "update scan_sessions set state='CANCELLED',finished_ms=? where id=? and state='RUNNING'",
                  w.now(),
                  id,
                ).changes === 1,
                "STALE_PLAN",
              );
              s.run(
                "update tasks set status='CANCELLED',updated_ms=? where id=? and kind in ('SCAN','RESCAN') and status='RUNNING'",
                w.now(),
                id,
              );
              return { id, state: "CANCELLED" };
            }
            check(
              !id &&
                (c.sim || (g.connected && g.latch === "NONE")) &&
                ["all", "container"].includes(b.scope),
              "NOT_READY",
            );
            const a = b.scope === "container" ? w.box(b.containerId) : null;
            return a ? enqueue("RESCAN", { uid: a.uid }) : enqueue("SCAN");
          }
          if (root === "organize") {
            check(b.scope === "warehouse" && typeof b.dryRun === "boolean");
            if (b.dryRun && b.detail === true) return w.preview();
            const m = w.plan();
            if (b.dryRun)
              return m ? { src: m.a.id, dst: m.b.id, count: m.n } : null;
            check(c.sim && g.armed, "NOT_READY");
            return enqueue("ORGANIZE");
          }
          if (root === "config") {
            const next = config(env);
            const topology = (cfg: typeof c) =>
              digest([
                cfg.binding,
                cfg.db,
                cfg.mode,
                cfg.o,
                cfg.s,
                cfg.r,
                {
                  ...cfg.warehouse,
                  rules: cfg.warehouse.rules.map((x) => [x.id, x.zone]),
                },
              ]);
            const supported = topology(c) === topology(next);
            if (id === "preview") {
              configDraft = digest([next.version, meta.revision]);
              const affected = w
                .inventory()
                .filter(
                  (x) =>
                    x.category !==
                    classify(
                      x.baseId,
                      w.fields.get(x.variantId) ?? {},
                      next,
                      w.items,
                    ).category,
                );
              return {
                version: next.version,
                changed: c.version !== next.version,
                supported,
                affected: affected.reduce((n, x) => n + x.observed, 0),
              };
            }
            check(
              id === "apply" &&
                b.version === next.version &&
                configDraft === digest([next.version, meta.revision]) &&
                supported,
              "STALE_PLAN",
            );
            if (next.version === c.version) return { changed: false };
            check(
              c.sim &&
                !w.busy &&
                !w.bag &&
                !w.cursor &&
                g.latch === "NONE" &&
                !s.one(
                  "select id from orders where status in ('WAITING','QUEUED','PICKING','DELIVERING','REVIEW')",
                ),
              "NOT_READY",
            );
            g.stop();
            for (const x of next.warehouse.rules)
              s.run(
                "update categories set rule_json=?,priority=? where id=?",
                JSON.stringify(x),
                x.priority,
                x.id,
              );
            s.run(
              "update warehouses set config_version=?,revision=revision+1",
              next.version,
            );
            Object.assign(c, next);
            for (const a of w.boxes) {
              a.ok = false;
              a.physical = a.physical.map((x, i) =>
                x && w.fields.has(x.variantId)
                  ? w.stack(
                      x.baseId,
                      x.count,
                      w.fields.get(x.variantId),
                      x.maxStack,
                      a.id + i,
                    )
                  : x,
              );
              w.scan(a);
            }
            return { changed: true, version: next.version };
          }
          if (root === "blockages" && sub === "recheck") {
            const r = g.blocks.find((x) => x.id === id);
            check(
              r && r.epoch === b.expectedEpoch && recheckState(r) === "READY",
              "STALE_PLAN",
            );
            if (!c.sim) {
              w.probeRequest = { id: r.id, epoch: r.epoch };
              status = 202;
              return { queued: true, id: r.id };
            }
            const a = w.box(r.scope_key);
            return enqueue("PROBE", { uid: a.uid, id, epoch: r.epoch });
          }
          if (root === "survival") {
            check(
              (c.sim || c.mode === "live") && b.epoch === life.epoch,
              "STALE_PLAN",
            );
            if (id === "recheck") return enqueue("RESCAN");
            check(
              id === "authorize-food" &&
                life.status.phase === "VERIFIED" &&
                !w.bag &&
                !w.cursor &&
                life.food < 20 &&
                g.latch === "NONE",
              "NOT_READY",
            );
            if (!c.sim) {
              check(w.resident, "NOT_READY");
              w.resident.authorizeFood();
            } else life.foodOnly = true;
            return { foodOnly: true };
          }
          if (root === "custom-items") {
            check(b.expectedRuleRevision === w.revision, "STALE_PLAN");
            if (id === "preview") {
              const items = registry(b.items, c),
                previewId = uuid();
              let affected = 0,
                conflicts = 0,
                permissions = 0,
                migrations = 0;
              const restrictions = new Map<string, number>();
              for (const a of w.boxes)
                for (const x of a.slots) {
                  if (!x) continue;
                  const f = w.fields.get(x.variantId);
                  if (!f) {
                    restrictions.set(
                      "PENDING",
                      (restrictions.get("PENDING") ?? 0) + x.count,
                    );
                    continue;
                  }
                  const next = classify(x.baseId, f, c, items);
                  if (next.recognition === "CONFLICT") conflicts += x.count;
                  if (next.movable !== x.movable) permissions += x.count;
                  if (next.category !== x.category) migrations += x.count;
                  if (
                    next.recognition !== x.recognition ||
                    next.logicalId !== x.logicalId ||
                    next.effectivePolicy !== x.effectivePolicy ||
                    next.category !== x.category
                  ) {
                    affected += x.count;
                    if (!next.movable) {
                      const reason =
                        next.recognition === "MATCHED"
                          ? next.effectivePolicy
                          : next.recognition;
                      restrictions.set(
                        reason,
                        (restrictions.get(reason) ?? 0) + x.count,
                      );
                    }
                  }
                }
              for (const [key, d] of drafts)
                if (w.now() - d.at >= 300000) drafts.delete(key);
              if (drafts.size >= 32) drafts.delete(drafts.keys().next().value!);
              drafts.set(previewId, {
                items,
                rev: meta.revision,
                at: w.now(),
                config: c.version,
                rules: w.revision,
              });
              return {
                previewId,
                revision: meta.revision,
                restrictions: Object.fromEntries(restrictions),
                affected,
                conflicts,
                permissions,
                migrations,
              };
            }
            const d = drafts.get(b.previewId);
            check(
              id === "apply" &&
                d &&
                d.rev === meta.revision &&
                d.config === c.version &&
                d.rules === w.revision &&
                w.now() >= d.at &&
                w.now() - d.at < 300000 &&
                !w.busy &&
                !w.bag &&
                !w.cursor &&
                g.latch === "NONE" &&
                !s.one(
                  "select id from orders where status in ('WAITING','QUEUED','PICKING','DELIVERING','CANCELLING','REVIEW') union select task_id from transfers where phase not in ('COMPLETED','CANCELLED') union select id from survival_actions where state in ('INTENT','REVIEW') union select task_id from reservations",
                ),
              "STALE_PLAN",
            );
            g.stop();
            const version = w.revision + 1;
            s.run("delete from item_match_rules");
            s.run("delete from logical_items");
            for (const x of d.items) {
              s.run(
                "insert into logical_items values(?,?,?,?,?,?,?)",
                meta.id,
                x.id,
                x.baseId,
                x.names["zh-CN"],
                x.names["en-US"],
                x.category,
                x.policy,
              );
              for (const r of x.rules)
                s.run(
                  "insert into item_match_rules values(?,?,?,?,?,?)",
                  meta.id,
                  r.id,
                  x.id,
                  r.priority,
                  JSON.stringify(r.match),
                  +r.enabled,
                );
            }
            s.run(
              "insert into rule_history values(?,?,?,?)",
              meta.id,
              version,
              JSON.stringify(d.items),
              w.now(),
            );
            s.run(
              "update warehouses set revision=revision+1,rule_revision=?",
              version,
            );
            s.run(
              "update item_variants set movable=0,recognition='PENDING',effective_policy='READ_ONLY'",
            );
            w.items = d.items;
            w.revision = version;
            for (const a of w.boxes) {
              a.ok = false;
              if (c.sim) {
                a.physical = a.physical.map((x, i) =>
                  x && w.fields.has(x.variantId)
                    ? w.stack(
                        x.baseId,
                        x.count,
                        w.fields.get(x.variantId),
                        x.maxStack,
                        a.id + i,
                      )
                    : x,
                );
                w.scan(a);
              }
            }
            return { version };
          }
          throw Error("NOT_FOUND");
        };
        const result = s.tx(() => {
          const data = mutate();
          s.run(
            "insert into command_keys values(?,?,?,?,?)",
            meta.id,
            cache,
            hash,
            JSON.stringify({
              status,
              data: data?.token ? { grantId: data.grantId } : data,
            }),
            w.now(),
          );
          return data;
        });
        this.notify();
        return send(result, status);
      } catch (e) {
        const codes: Record<string, number> = {
          DENIED: 403,
          UNAUTHORIZED: 401,
          STALE_PLAN: 409,
          NOT_READY: 503,
          NOT_FOUND: 404,
          INSUFFICIENT: 409,
          LIMIT: 429,
          SPLIT_ORDER: 400,
          CHANNEL_DISABLED: 403,
        };
        const code =
          e instanceof Error && Object.hasOwn(codes, e.message)
            ? e.message
            : "INVALID";
        return res.status(codes[code] ?? 400).json({
          code,
          messageKey: "errors." + code,
          message: words[zh ? 0 : 1].errors?.[code] ?? code,
          params: {},
          retryable: code === "NOT_READY",
          requestId: uuid(),
        });
      }
    });
    app.use(
      (
        _err: unknown,
        _req: express.Request,
        res: express.Response,
        _next: express.NextFunction,
      ) => {
        res.status(400).json({ code: "INVALID" });
      },
    );
  }
  async tick() {
    const w = this.w,
      g = w.safety;
    if (!w.c.sim) {
      const revision = w.db.meta.revision,
        orders = w.db.one(
          "select coalesce(max(id),0) as n from order_events",
        ).n;
      const signature = JSON.stringify(this.life.status);
      if (signature !== this.lastLife) {
        this.lastLife = signature;
        this.liveRevision = -1;
      }
      if (revision !== this.liveRevision || orders !== this.orderRevision) {
        this.liveRevision = revision;
        this.orderRevision = orders;
        this.notify();
      }
      return;
    }
    if (this.running || g.latch !== "NONE") return;
    this.running = true;
    try {
      const old = w.db.meta.revision,
        changes = Number(w.db.one("select total_changes() n").n);
      const job = this.queue.claim(this.life.ready);
      if (job) await this.queue.run(job);
      else {
        const due = g.blocks.find(
          (b) =>
            b.due_ms !== null &&
            b.due_ms <= w.now() &&
            b.scope === "CONTAINER" &&
            [
              "OPEN_TIMEOUT",
              "PLAYER_ACTIVE",
              "UNLOADED",
              "NO_CAPACITY",
            ].includes(b.reason_code),
        );
        if (due) {
          const a = w.boxes.find((x) =>
            [x.id, x.uid, x.uid + ":" + x.generation].includes(due.scope_key),
          );
          if (a)
            await g
              .probe(
                due.id,
                due.epoch,
                async () =>
                  samePhysical(a) &&
                  w.now() >= a.cool &&
                  (due.reason_code !== "NO_CAPACITY" ||
                    a.physical.some((x) => !x)),
              )
              .catch(() => {});
        }
        for (const a of w.boxes)
          if (
            !a.active &&
            w.now() >= a.due &&
            (!w.fresh(a) || w.now() - a.last >= w.c.timing.inputPollMs)
          )
            w.scan(a);
        this.life.tick();
        this.orders.release();
        await this.orders.notifyReady();
        const o = w.db.one(
          "select id from orders where status in ('QUEUED','PICKING','DELIVERING','WAITING') order by status='WAITING',updated_ms limit 1",
        );
        if (o && this.life.ready && g.armed) this.orders.tick(o.id);
        if (
          (!o || this.orders.get(o.id).status === "WAITING") &&
          g.armed &&
          this.life.ready
        ) {
          const m = w.plan();
          if (m) w.execute(m);
        }
      }
      if (
        job ||
        old !== w.db.meta.revision ||
        changes !== Number(w.db.one("select total_changes() n").n)
      )
        this.notify();
    } catch {
      g.stop("REVIEW");
    } finally {
      this.running = false;
    }
  }
}
function samePhysical(a: import("./world.js").Box) {
  return !a.active && a.physical.length === a.slots.length;
}
