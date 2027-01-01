import { walk, inside, type Warehouse, type Pos } from "./config.js";
export function path(
  w: Warehouse,
  start: Pos,
  goal: (p: Pos) => boolean,
  safe: (p: Pos) => boolean,
  signal?: AbortSignal,
  limit = 20000,
) {
  const q = [start],
    parents = new Map<string, Pos | null>([[String(start), null]]);
  for (let i = 0; i < q.length && i < limit; i++) {
    signal?.throwIfAborted();
    const p = q[i];
    if (!walk(w, p) || !safe(p)) continue;
    if (goal(p)) {
      const result: Pos[] = [];
      for (let x: Pos | null = p; x; x = parents.get(String(x))!)
        result.unshift(x);
      return result;
    }
    for (const [dx, dz] of [
      [1, 0],
      [-1, 0],
      [0, 1],
      [0, -1],
    ]) {
      const a: Pos = [p[0] + dx, p[1], p[2] + dz];
      if (!parents.has(String(a))) {
        parents.set(String(a), p);
        q.push(a);
      }
    }
  }
  return [];
}
export type Half = { at: Pos; kind: string; type: string; facing: string };
function partner(h: Half): Pos {
  const [x, y, z] = h.at,
    i = ["north", "east", "south", "west"].indexOf(h.facing),
    k = h.type === "left" ? 1 : -1;
  return [x + [1, 0, -1, 0][i] * k, y, z + [0, 1, 0, -1][i] * k];
}
export function halves(
  w: Warehouse,
  h: Half,
  lookup: (p: Pos) => Half | undefined,
) {
  if (!inside(w.bounds, h.at) || !["barrel", "chest"].includes(h.kind))
    return [];
  if (h.kind === "barrel" || h.type === "single") return [h.at];
  const p = partner(h);
  if (!inside(w.bounds, p)) return [];
  const b = lookup(p);
  if (
    !b ||
    b.kind !== h.kind ||
    b.facing !== h.facing ||
    !["left", "right"].includes(b.type) ||
    b.type === h.type ||
    String(partner(b)) !== String(h.at)
  )
    return [];
  if (
    w.zones.some((z) => inside(z, h.at) !== inside(z, p)) ||
    w.containers.filter((c) => [String(p), String(h.at)].includes(String(c.at)))
      .length > 1
  )
    return [];
  return [h.at, p].sort((a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2]);
}
