import { z } from "zod";
import { digest, check, type Config } from "../config.js";
type Fields = Record<string, any>;
export function canonical(v: any): string {
  if (v === null) return "null";
  if (Array.isArray(v)) return "[" + v.map(canonical).join(",") + "]";
  if (typeof v === "object")
    return (
      (ArrayBuffer.isView(v) ? v.constructor.name : "") +
      "{" +
      Object.keys(v)
        .sort()
        .map((k) => JSON.stringify(k) + ":" + canonical(v[k]))
        .join(",") +
      "}"
    );
  return (
    typeof v + ":" + (typeof v === "string" ? JSON.stringify(v) : String(v))
  );
}
const id = z.string().regex(/^[\w:.-]+$/),
  map = z.record(id, z.json()).refine((x) => Object.keys(x).length > 0);
const match = z
  .strictObject({
    customData: map.optional(),
    components: map.optional(),
    displayName: z.string().min(1).optional(),
    loreContains: z.array(z.string().min(1)).min(1).optional(),
    customModelData: z.union([z.number(), map]).optional(),
  })
  .refine((x) => Object.keys(x).length > 0);
const list = z.array(
  z.strictObject({
    id: id.regex(/^custom:/),
    baseId: id.regex(/^[\w.-]+:[\w.-]+$/),
    names: z.strictObject({
      "zh-CN": z.string().min(1),
      "en-US": z.string().min(1),
    }),
    category: id.nullable(),
    policy: z.enum([
      "NORMAL",
      "NO_MERGE",
      "MOVE_WHOLE_STACK",
      "READ_ONLY",
      "IGNORE",
    ]),
    rules: z
      .array(
        z.strictObject({
          id,
          enabled: z.boolean(),
          priority: z.int().min(0).max(1000),
          match,
        }),
      )
      .min(1),
  }),
);
export type Registry = z.infer<typeof list>;
export function registry(raw: unknown, c: Config) {
  const str = JSON.stringify(raw);
  check(
    Buffer.byteLength(str) <= 1048576 &&
      !/(__proto__|constructor|prototype|serial|token|owner|signature|uuid|pages|password)/i.test(
        str,
      ) &&
      (c.sim || !str.includes("demo:")),
  );
  function depth(x: any, d = 0) {
    check(d <= 16);
    if (x && typeof x === "object")
      Object.values(x).forEach((y) => depth(y, d + 1));
  }
  depth(raw);
  const a = list.parse(raw),
    rules = a.flatMap((x) => x.rules);
  for (const g of [a, rules])
    check(g.length <= 1000 && new Set(g.map((x) => x.id)).size === g.length);
  for (const x of a)
    check(
      x.category
        ? c.warehouse.rules.some((r) => r.id === x.category)
        : ["IGNORE", "READ_ONLY"].includes(x.policy),
    );
  return a;
}
const plain = (s: string) => s.replace(/§./g, "");
function matches(m: Fields, f: Fields) {
  return Object.entries(m).every(([k, v]) => {
    if (!Object.hasOwn(f, k)) return false;
    if (k === "displayName")
      return typeof f[k] === "string" && plain(f[k]) === v;
    if (k === "loreContains")
      return (
        Array.isArray(f.lore) &&
        v.every((l: string) => f.lore.map(plain).includes(l))
      );
    if (["components", "customData"].includes(k))
      return Object.entries(v).every(
        ([key, x]) =>
          f[k] &&
          Object.hasOwn(f[k], key) &&
          canonical(f[k][key]) === canonical(x),
      );
    return canonical(v) === canonical(f[k]);
  });
}
export function classify(
  baseId: string,
  fields: Fields,
  c: Config,
  items: Registry = [],
  ruleRevision = 0,
  version = "sim",
  salt = "",
) {
  const broken = !!(fields.decodeError || fields.unknownComponent);
  const variantId = digest(
    canonical([version, baseId, fields, broken ? salt : null]),
  );
  const hits = items
    .filter((x) => x.baseId === baseId)
    .flatMap((x) =>
      x.rules
        .filter(
          (r) =>
            r.enabled &&
            matches(r.match, { ...fields, loreContains: fields.lore }),
        )
        .map((r) => ({
          x,
          r,
          strong:
            c.sim &&
            typeof r.match.customData?.["demo:item_id"] === "string" &&
            !!r.match.customData["demo:item_id"].trim(),
        })),
    )
    .sort(
      (a, b) =>
        Number(b.strong) - Number(a.strong) || b.r.priority - a.r.priority,
    );
  const conflict = new Set(hits.map((h) => h.x.id)).size > 1;
  const recognition = broken
    ? "UNPARSEABLE"
    : conflict
      ? "CONFLICT"
      : hits.length
        ? "MATCHED"
        : Object.keys(fields).length
          ? "UNKNOWN"
          : "VANILLA";
  const x = recognition === "MATCHED" ? hits[0].x : null;
  let category = x?.category ?? null,
    effectivePolicy: Registry[number]["policy"] =
      recognition === "VANILLA" ? "NORMAL" : "READ_ONLY";
  const reasonCodes: string[] = [];
  if (recognition === "VANILLA") {
    const rules = c.warehouse.rules
      .map((r) => ({
        r,
        level: r.names?.includes(baseId)
          ? 2
          : r.patterns?.some((p) =>
                new RegExp(
                  "^" + p.replaceAll(".", "\\.").replaceAll("*", ".*") + "$",
                ).test(baseId),
              )
            ? 1
            : 0,
      }))
      .filter((a) => a.level)
      .sort((a, b) => b.level - a.level || b.r.priority - a.r.priority);
    if (rules.length) {
      if (
        rules[1]?.level === rules[0].level &&
        rules[1].r.priority === rules[0].r.priority
      ) {
        reasonCodes.push("CONFLICT");
        effectivePolicy = "READ_ONLY";
      } else category = rules[0].r.id;
    }
  } else if (x && hits[0].strong && c.policy.moveSpecialItems)
    effectivePolicy = x.policy;
  if (
    /shulker_box|bundle|book|map$|potion|player_head/.test(baseId) ||
    /serial|owner|bound|binding|private|uuid|contents|container|pages|signature|token|skull|profile/i.test(
      canonical(fields),
    ) ||
    c.policy.protectedBaseIds.includes(baseId)
  )
    effectivePolicy = "READ_ONLY";
  if (
    /_(sword|axe|pickaxe|hoe|shovel|boots|leggings|helmet|chestplate)$|elytra|bow$|shield|trident|shears|fishing_rod/.test(
      baseId,
    ) &&
    effectivePolicy !== "READ_ONLY"
  )
    effectivePolicy = x ? "MOVE_WHOLE_STACK" : "READ_ONLY";
  if (x?.policy === "IGNORE") effectivePolicy = "IGNORE";
  const movable = !["IGNORE", "READ_ONLY"].includes(effectivePolicy);
  if (!movable) reasonCodes.push(recognition);
  return {
    baseId,
    variantId,
    recognition,
    category,
    logicalId: x?.id ?? null,
    effectivePolicy,
    movable,
    reasonCodes,
    matchedRuleIds: hits.map((h) => h.r.id),
    ruleRevision,
  };
}
export type Stack = ReturnType<typeof classify> & {
  count: number;
  maxStack: number;
};
export function capacity(s: Stack, d: Stack | null) {
  return !s.movable
    ? 0
    : !d
      ? s.maxStack
      : d.movable &&
          s.effectivePolicy === "NORMAL" &&
          d.variantId === s.variantId &&
          s.maxStack === d.maxStack
        ? s.maxStack - d.count
        : 0;
}
