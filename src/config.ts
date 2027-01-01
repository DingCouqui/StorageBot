import { z } from "zod";
import { readFileSync, existsSync } from "node:fs";
import { parse } from "yaml";
import { createHash } from "node:crypto";
import { resolve } from "node:path";
export const read = (p: string) =>
  parse(readFileSync(p, "utf8"), { maxAliasCount: 0 });
export const fixture = (n: string) =>
  JSON.parse(readFileSync("acceptance/" + n + ".json", "utf8"));
export const digest = (x: unknown) =>
  createHash("sha256").update(JSON.stringify(x)).digest("hex");
export const check: (v: unknown, msg?: string) => asserts v = (
  v,
  msg = "INVALID",
) => {
  if (!v) throw Error(msg);
};
const id = z.string().regex(/^[\w.-]+$/),
  int = z.int(),
  n = int.positive(),
  pos = z.tuple([int, int, int]),
  ids = z.array(id),
  labels = z
    .strictObject({ "zh-CN": z.string(), "en-US": z.string() })
    .optional();
export type Pos = z.infer<typeof pos>;
const area = z.strictObject({ min: pos, max: pos }),
  base = z.string().regex(/^[a-z0-9_]+:[a-z0-9_./-]+$/);
export const inside = (a: z.infer<typeof area>, p: Pos) =>
  p.every((x, i) => x >= a.min[i] && x <= a.max[i]);
const schema = z.strictObject({
  schemaVersion: z.literal(1),
  warehouse: z.strictObject({
    id,
    name: z.string(),
    serverKey: z.string().min(1),
    dimension: base,
    bounds: area,
    home: pos,
    walkAreas: z.array(area),
    denyAreas: z.array(area),
    discover: z.array(z.enum(["chest", "barrel"])),
    unassigned: z.literal("READ_ONLY"),
    zones: z.array(area.extend({ id, labels })),
    containers: z.array(
      z.strictObject({
        id,
        kind: z.enum(["chest", "barrel", "double_chest"]),
        at: pos,
        role: z.enum([
          "INPUT",
          "STORAGE",
          "OUTPUT",
          "MIXED",
          "EXCEPTION",
          "IGNORED",
          "OVERFLOW",
          "READ_ONLY",
        ]),
        zone: id.optional(),
        category: id.optional(),
      }),
    ),
    rules: z.array(
      z.strictObject({
        id,
        labels,
        priority: int,
        zone: id,
        names: z.array(base).optional(),
        patterns: z.array(z.string().regex(/^[\w:./*-]+$/)).optional(),
        tags: ids.optional(),
      }),
    ),
    fallback: z.literal("EXCEPTION"),
  }),
  timing: z.strictObject({
    lidDebounceMs: n,
    playerCooldownMs: n,
    interactionTimeoutMs: n,
    movementTimeoutMs: n,
    inputPollMs: n,
    hotPollMs: n,
    normalPollMs: n,
    fullScanMs: n,
    reservationMs: n,
    maxReadRetries: int.min(0).max(3),
  }),
  policy: z.strictObject({
    nearPlayerRadius: n,
    useOverflow: z.boolean(),
    autoCompact: z.boolean(),
    allowReassignEmpty: z.boolean(),
    moveSpecialItems: z.boolean(),
    transportSlots: z.literal(27),
    maxStackMovesPerTask: z.literal(1),
    protectedBaseIds: z.array(base).default([]),
  }),
});
export type Warehouse = z.infer<typeof schema>["warehouse"];
export const walk = (w: Warehouse, p: Pos) =>
  inside(w.bounds, p) &&
  inside(w.bounds, [p[0], p[1] + 1, p[2]]) &&
  w.walkAreas.some((a) => inside(a, p)) &&
  !w.denyAreas.some((a) => inside(a, p) || inside(a, [p[0], p[1] + 1, p[2]]));
const bool = z.boolean(),
  foods = z
    .array(base.regex(/^minecraft:/))
    .refine((a) => new Set(a).size === a.length);
export const survival = z.strictObject({
  schemaVersion: z.literal(1),
  serverKey: z.string(),
  warehouseId: id,
  hunger: z.strictObject({
    target: z.literal(20),
    criticalAtOrBelow: z.literal(6),
    autoEat: bool,
    confirmationMs: n,
  }),
  supply: z
    .strictObject({
      autoResupply: bool,
      sources: ids,
      hotbarIndex: z.literal(8),
      reserveBelow: n,
      targetReserve: n.max(64),
      pollMs: n,
      foods,
      warehouse: z
        .strictObject({
          enabled: bool,
          allowedFoods: foods,
          minRemainingPerFood: int.nonnegative().default(64),
        })
        .default({ enabled: false, allowedFoods: [], minRemainingPerFood: 64 }),
    })
    .refine((s) => s.reserveBelow <= s.targetReserve),
  health: z.strictObject({
    suspendRatio: z.literal(0.6),
    criticalRatio: z.literal(0.3),
    resumeRatio: z.literal(0.9),
    stableMs: n.min(10000),
  }),
  death: z.strictObject({
    autoRespawn: bool,
    resumeAfterVerifiedDeath: bool,
    respawnTimeoutMs: n,
    home: z.strictObject({
      enabled: bool,
      allowedFrom: z.array(base),
      expectedLanding: pos,
      radius: n,
      timeoutMs: n,
    }),
  }),
});
const order = z.strictObject({
  schemaVersion: z.literal(1),
  channels: z.strictObject({
    WHISPER: bool,
    PUBLIC: bool,
    WEB: bool,
    CONSOLE: bool,
  }),
  publicPrefix: z.literal("!sb"),
  defaultMode: z.enum(["FIXED", "DYNAMIC"]),
  fixedLabels: ids,
  dynamicPool: ids,
  requestLimitPerMinute: n,
  maxOpenOrdersPerOwner: n,
  maxLines: n,
  maxUnits: n,
  repeatWindowMs: n,
  emptyCooldownMs: n,
  waitTimeoutMs: n,
  webGrantTtlMs: n,
  trustedPlayers: z.array(z.unknown()),
});
const recovery = z.strictObject({
  schemaVersion: z.literal(1),
  authorization: z.enum(["SESSION_RECOVERY", "MANUAL", "PERSISTENT"]),
  ordinaryProbeBudgetPercent: n.max(100),
  windowMs: n,
  backoffFactor: n,
  jitter: z.number().min(0).max(0.2),
  successThreshold: n.min(2),
  transientFailureThreshold: n,
  maxInFlightProbes: z.literal(1),
  delayMs: z.record(id, z.tuple([n, n])),
});
export function config(
  e: NodeJS.ProcessEnv = {},
  profile: "local" | "local.pair" | "local.sort" = "local",
) {
  const mode = z
      .enum(["sim", "live", "observe"])
      .parse(e.STORAGEBOT_MODE ?? "sim"),
    sim = mode === "sim",
    path = e.STORAGEBOT_CONFIG ?? "config/demo.yaml",
    db = e.STORAGEBOT_DB ?? "data/demo.sqlite";
  check(
    ["false", "true"].includes(e.STORAGEBOT_ALLOW_WRITE ?? "false"),
    "STORAGEBOT_ALLOW_WRITE",
  );
  if (!sim) {
    for (const k of [
      "MC_HOST",
      "MC_PORT",
      "MC_VERSION",
      "MC_USERNAME",
      "MC_AUTH",
      "STORAGEBOT_CONFIG",
      "STORAGEBOT_DB",
    ])
      check(e[k]?.trim(), k);
    check(
      ["microsoft", "offline"].includes(e.MC_AUTH!) &&
        n.max(65535).safeParse(Number(e.MC_PORT)).success,
      "MC_AUTH/MC_PORT",
    );
    check(
      resolve(path) === resolve("config/" + profile + ".yaml") &&
        resolve(db) !== resolve("data/demo.sqlite"),
      "STORAGEBOT_CONFIG/DB",
    );
  }
  const data = schema.parse(read(path)),
    w = data.warehouse;
  if (sim)
    check(w.id === "demo" && w.serverKey === "simulation", "warehouse.id");
  else
    check(
      w.id !== "demo" && w.serverKey !== "simulation",
      "warehouse.serverKey",
    );
  const suffix = sim ? "demo" : "local",
    file = "config/survival." + suffix + ".yaml",
    s = sim || existsSync(file) ? survival.parse(read(file)) : null;
  const op = "config/orders." + suffix + ".yaml",
    o = sim || existsSync(op) ? order.parse(read(op)) : null,
    r = recovery.parse(read("config/recovery.yaml"));
  if (sim) {
    w.containers.push(
      ...fixture("orders").extraOutputs,
      fixture("survival").addContainer,
    );
    w.rules.push(fixture("custom-paper").overrides.addCategory);
  }
  for (const a of [w.bounds, ...w.walkAreas, ...w.denyAreas, ...w.zones])
    check(
      inside(a, a.min) && inside(w.bounds, a.min) && inside(w.bounds, a.max),
      "warehouse.bounds",
    );
  check(walk(w, w.home), "warehouse.home");
  for (const a of [w.containers, w.zones, w.rules])
    check(
      new Set(a.map((x) => x.id)).size === a.length,
      "warehouse.duplicateId",
    );
  check(
    new Set(w.containers.map((x) => String(x.at))).size === w.containers.length,
    "containers.at",
  );
  for (const a of w.zones)
    for (const b of w.zones)
      check(
        a === b || a.min.some((x, i) => x > b.max[i] || a.max[i] < b.min[i]),
        "zones.overlap",
      );
  for (const a of w.rules)
    check(
      w.zones.some((b) => b.id === a.zone),
      "rules.zone",
    );
  for (const c of w.containers) {
    check(
      inside(w.bounds, c.at) &&
        (!c.zone
          ? c.role !== "STORAGE"
          : w.zones.some((a) => a.id === c.zone && inside(a, c.at))),
      "containers.zone",
    );
    if (c.category)
      check(
        w.rules.some((a) => a.id === c.category && a.zone === c.zone),
        "containers.category",
      );
  }
  if (s) {
    check(
      s.serverKey === w.serverKey &&
        s.warehouseId === w.id &&
        walk(w, s.death.home.expectedLanding),
      "survival.binding",
    );
    for (const l of s.supply.sources)
      check(
        w.containers.some((c) => c.id === l && c.role === "READ_ONLY"),
        "supply.sources",
      );
  }
  if (o) {
    const pool = [...o.fixedLabels, ...o.dynamicPool];
    check(
      (sim || !o.trustedPlayers.length) &&
        new Set(pool).size === pool.length &&
        pool.every((l) =>
          w.containers.some((c) => c.id === l && c.role === "OUTPUT"),
        ),
      "orders.pool",
    );
  }
  return {
    ...data,
    s,
    o,
    r,
    db,
    mode,
    sim,
    binding: sim
      ? "simulation"
      : digest([
          w.serverKey,
          e.MC_HOST,
          e.MC_PORT,
          w.dimension,
          e.MC_VERSION,
          e.MC_AUTH,
          e.MC_USERNAME,
        ]),
    version: digest([data, s, o, r]),
  };
}
export type Config = ReturnType<typeof config>;
