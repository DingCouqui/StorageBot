import { randomUUID } from "node:crypto";
import { check, digest } from "./config.js";
import type { World } from "./world.js";
export class Queue {
  streak = 0;
  constructor(public w: World) {}
  get length() {
    return this.w.db.one("select count(*) n from tasks where status='QUEUED'")
      .n;
  }
  add(
    kind: "RESCAN" | "SCAN" | "ORGANIZE" | "PROBE",
    args: Record<string, unknown> = {},
  ) {
    const w = this.w,
      db = w.db,
      t = w.now(),
      key = digest([kind, args, w.c.version, w.revision]);
    const old = db.one(
      "select id from tasks where dedupe_key=? and status in ('QUEUED','RUNNING')",
      key,
    );
    if (old) return old.id;
    check(this.length < 100, "NOT_READY");
    const id = randomUUID();
    db.run(
      "insert into tasks(id,warehouse_id,kind,priority,dedupe_key,config_version,status,payload_json,due_ms,created_ms,updated_ms) values(?,?,?,?,?,?,'QUEUED',?,?,?,?)",
      id,
      w.c.warehouse.id,
      kind,
      { RESCAN: 2, SCAN: 5, ORGANIZE: 3, PROBE: 2 }[kind],
      key,
      w.c.version,
      JSON.stringify({ ...args, ruleRevision: w.revision }),
      t,
      t,
      t,
    );
    return id;
  }
  claim(ready: boolean) {
    const w = this.w,
      s = w.db,
      t = w.now();
    if (w.safety.latch !== "NONE" || w.busy || !w.c.sim) return;
    return s.tx(() => {
      const row = s.one(
        "select * from tasks where status='QUEUED' and due_ms<=? and kind in ('RESCAN','SCAN','PROBE','ORGANIZE') and (kind!='ORGANIZE' or ?) order by case when ? and kind='SCAN' then 1 else max(2,priority-cast((?-created_ms)/300000 as integer)) end,created_ms,rowid limit 1",
        t,
        +(ready && w.safety.armed),
        +(this.streak >= 10),
        t,
      );
      if (!row) return;
      const args = JSON.parse(row.payload_json);
      if (
        row.config_version !== w.c.version ||
        args.ruleRevision !== w.revision
      ) {
        s.run(
          "update tasks set status='CANCELLED',updated_ms=? where id=?",
          t,
          row.id,
        );
        return;
      }
      check(
        s.run(
          "update tasks set status='RUNNING',attempts=attempts+1,updated_ms=? where id=? and status='QUEUED'",
          t,
          row.id,
        ).changes,
      );
      this.streak = row.kind === "SCAN" ? 0 : this.streak + 1;
      return { id: row.id, kind: row.kind, args };
    });
  }
  async run(job: NonNullable<ReturnType<Queue["claim"]>>) {
    const w = this.w,
      s = w.db,
      { kind, args, id } = job;
    try {
      if (kind === "PROBE") {
        const a = w.box(args.uid);
        await w.safety.probe(
          args.id,
          args.epoch,
          async () =>
            !a.active &&
            w.now() >= a.cool &&
            a.physical.length === a.slots.length,
        );
      } else if (kind === "ORGANIZE") {
        const m = w.plan();
        if (m) w.execute(m);
      } else if (args.uid) check(w.scan(w.box(args.uid)), "STALE_PLAN");
      else w.survey();
      s.run(
        "update tasks set status='DONE',updated_ms=? where id=?",
        w.now(),
        id,
      );
    } catch (e) {
      s.run(
        "update tasks set status='FAILED',updated_ms=? where id=?",
        w.now(),
        id,
      );
      if (!(e instanceof Error && e.message === "STALE_PLAN")) throw e;
    }
  }
}
