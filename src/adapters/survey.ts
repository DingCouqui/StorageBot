import { randomUUID } from "node:crypto";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { inside, type Pos } from "../config.js";
import { halves, type Half } from "../space.js";
import type { World, Box } from "../world.js";

// Only read-only work can be cancelled here. Item transfers own their reservations.
export class Survey {
  readonly id: string;
  readonly started: number;
  readonly coverage = {
    expected: [] as string[],
    done: [] as string[],
    failed: [] as string[],
    unloaded: [] as string[],
    loadedChunks: [] as string[],
    missingChunks: [] as string[],
    unresolved: [] as string[],
  };
  constructor(
    readonly w: World,
    readonly uid?: string,
    job?: string,
  ) {
    this.id = job ?? randomUUID();
    this.started = w.now();
    this.targets();
    w.db.run(
      "insert into scan_sessions values(?,?,?,null,'RUNNING',?)",
      this.id,
      w.c.warehouse.id,
      this.started,
      this.json(),
    );
  }
  targets() {
    const { w, coverage } = this;
    coverage.expected = this.uid
      ? w.boxes.filter((a) => a.uid === this.uid).map((a) => a.id)
      : [
          ...new Set([
            ...w.c.warehouse.containers
              .filter((d) => d.role !== "IGNORED")
              .map((d) => d.id),
            ...w.boxes.map((a) => a.id),
          ]),
        ];
  }
  json() {
    return JSON.stringify({
      ...this.coverage,
      scope: this.uid ? "container" : "all",
    });
  }
  get current() {
    return !!this.w.db.one(
      "select 1 from scan_sessions where id=? and state='RUNNING'",
      this.id,
    );
  }
  save() {
    this.w.db.run(
      "update scan_sessions set coverage_json=? where id=? and state='RUNNING'",
      this.json(),
      this.id,
    );
  }
  record(a: Box, verified: boolean) {
    const c = this.coverage;
    if (verified && a.ok && a.last >= this.started && this.w.fresh(a))
      c.done.push(a.id);
    else if (
      this.w.db.one("select availability from containers where id=?", a.uid)
        ?.availability === "UNLOADED"
    )
      c.unloaded.push(a.id);
    else c.failed.push(a.id);
    this.save();
  }
  finish(cancel = false) {
    const w = this.w,
      c = this.coverage;
    const accounted = new Set([...c.done, ...c.failed, ...c.unloaded]);
    if (!cancel)
      for (const id of c.expected) if (!accounted.has(id)) c.failed.push(id);
    const complete =
      c.expected.length > 0 &&
      c.done.length === c.expected.length &&
      !c.missingChunks.length &&
      !c.unresolved.length;
    const state = cancel ? "CANCELLED" : complete ? "COMPLETE" : "PARTIAL";
    w.db.tx(() => {
      if (
        w.db.run(
          "update scan_sessions set finished_ms=?,state=?,coverage_json=? where id=? and state='RUNNING'",
          w.now(),
          state,
          this.json(),
          this.id,
        ).changes
      )
        w.db.run(
          "update tasks set status=?,updated_ms=?,error_code=? where id=? and kind in ('SCAN','RESCAN') and status='RUNNING'",
          cancel ? "CANCELLED" : complete ? "DONE" : "FAILED",
          w.now(),
          state === "PARTIAL" ? "PARTIAL" : null,
          this.id,
        );
    });
  }
  async discover(lookup: (p: Pos) => Half | undefined, alive: () => boolean) {
    const w = this.w,
      wh = w.c.warehouse,
      { min, max } = wh.bounds,
      c = this.coverage;
    const valid = () => alive() && this.current && w.safety.latch === "NONE";
    let count = 0;
    for (let cx = min[0] >> 4; cx <= max[0] >> 4; cx++)
      for (let cz = min[2] >> 4; cz <= max[2] >> 4; cz++) {
        if (!valid()) return;
        const key = cx + "," + cz,
          x0 = Math.max(min[0], cx * 16),
          z0 = Math.max(min[2], cz * 16);
        let loaded = true;
        chunk: for (let x = x0; x <= Math.min(max[0], cx * 16 + 15); x++)
          for (let z = z0; z <= Math.min(max[2], cz * 16 + 15); z++)
            for (let y = min[1]; y <= max[1]; y++) {
              if (++count % 512 === 0) {
                await yieldTurn();
                if (!valid()) return;
              }
              const p: Pos = [x, y, z];
              if (wh.denyAreas.some((d) => inside(d, p))) continue;
              const h = lookup(p);
              if (!h) {
                loaded = false;
                break chunk;
              }
              if (
                (h.kind !== "chest" && h.kind !== "barrel") ||
                !wh.discover.includes(h.kind)
              )
                continue;
              if (
                wh.containers.some(
                  (d) => d.role === "IGNORED" && String(d.at) === String(p),
                )
              )
                continue;
              const pair = halves(wh, h, lookup);
              if (!pair.length) {
                c.unresolved.push(String(p));
                continue;
              }
              if (String(pair[0]) === String(p)) w.discover(pair, h.kind);
            }
        (loaded ? c.loadedChunks : c.missingChunks).push(key);
        if ((c.loadedChunks.length + c.missingChunks.length) % 16 === 0) {
          this.save();
          await yieldTurn();
        }
      }
    this.targets();
    this.save();
  }
}
export function nextSurvey(w: World, full: boolean) {
  const s = w.db,
    t = w.now();
  return s.tx(() => {
    const job = s.one(
      "select * from tasks where kind in ('SCAN','RESCAN') and status='QUEUED' and due_ms<=? order by priority,created_ms,rowid limit 1",
      t,
    );
    if (!job) return full ? new Survey(w) : undefined;
    const args = JSON.parse(job.payload_json);
    if (
      job.config_version !== w.c.version ||
      args.ruleRevision !== w.revision ||
      (args.uid && !w.boxes.some((a) => a.uid === args.uid))
    ) {
      s.run(
        "update tasks set status='CANCELLED',updated_ms=? where id=?",
        t,
        job.id,
      );
      return;
    }
    s.run(
      "update tasks set status='RUNNING',attempts=attempts+1,updated_ms=? where id=?",
      t,
      job.id,
    );
    return new Survey(w, args.uid, job.id);
  });
}
