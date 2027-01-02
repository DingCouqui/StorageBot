import { halves, type Half } from "../space.js";
import type { Pos } from "../config.js";
import type { World, Box } from "../world.js";

export class Topology {
  private broken = new Set<string>();
  private observations = new Map<string, { key: string; at: number }>();
  constructor(private w: World) {}
  removed(a: Box) {
    this.broken.add(a.uid);
    a.ok = false;
  }
  pending(a: Box) {
    return this.broken.has(a.uid) || this.observations.has(a.uid);
  }
  inspect(read: (p: Pos) => Half | undefined) {
    const w = this.w,
      wh = w.c.warehouse;
    let changed = false;
    for (const a of [...w.boxes]) {
      const h = read(a.at),
        other = a.other ? read(a.other) : null;
      if (!h || other === undefined) {
        this.observations.delete(a.uid);
        continue;
      }
      const pair = halves(wh, h, read);
      if (
        !this.broken.has(a.uid) &&
        h.kind === (a.other ? "chest" : a.kind) &&
        JSON.stringify(pair) ===
          JSON.stringify(a.other ? [a.at, a.other] : [a.at])
      ) {
        this.observations.delete(a.uid);
        continue;
      }
      a.ok = false;
      // An unresolved partner or an unloaded neighbour is not proof of removal.
      if (
        h.kind === "chest" &&
        !pair.length &&
        h.type !== "single" &&
        !this.broken.has(a.uid)
      )
        continue;
      const key = JSON.stringify([h, other, pair]),
        prev = this.observations.get(a.uid);
      if (!prev || key !== prev.key) {
        this.observations.set(a.uid, { key, at: w.now() });
        continue;
      }
      if (w.now() - prev.at < whDelay(w)) continue;
      w.retire(a, true);
      this.broken.delete(a.uid);
      this.observations.delete(a.uid);
      changed = true;
      if (w.safety.latch !== "NONE") return true;
    }
    for (const def of wh.containers) {
      if (def.role === "IGNORED" || w.boxes.some((a) => a.id === def.id))
        continue;
      const h = read(def.at);
      if (!h) continue;
      const pair = halves(wh, h, read);
      if (
        !pair.length ||
        w.boxes.some((a) =>
          pair.some((p) => [String(a.at), String(a.other)].includes(String(p))),
        )
      )
        continue;
      const actual = pair.length === 2 ? "double_chest" : h.kind;
      if (actual !== def.kind) continue;
      if (pair.length === 2) w.registerDouble(def.id, pair[0], pair[1]);
      else w.registerSingle(def.id);
      w.event(w.box(def.id), false);
      changed = true;
    }
    return changed;
  }
}
const whDelay = (w: World) => Math.max(1000, w.c.timing.lidDebounceMs);
