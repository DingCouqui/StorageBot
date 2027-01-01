import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync, existsSync, unlinkSync } from "node:fs";
import { resolve } from "node:path";
import { check, digest } from "./config.js";
import type { Store } from "./store.js";
export class Safety {
  sessionIdentity = "";
  armed = false;
  intent = false;
  connected = false;
  recovering = false;
  epoch = 0;
  busy = false;
  budget: [number, number][] = [];
  constructor(
    public store: Store,
    public now: () => number,
    public random = Math.random,
  ) {
    this.epoch = store.one(
      "select connection_epoch from runtime_state",
    ).connection_epoch;
    if (store.c.sim) {
      this.connected = true;
      this.armed = this.latch === "NONE";
    }
  }
  get latch() {
    return this.store.one("select latch from runtime_state").latch as string;
  }
  get blocks() {
    return this.store.rows("select * from blockages where resolved_ms is null");
  }
  get health() {
    return this.latch !== "NONE"
      ? "PAUSED"
      : !this.connected || this.blocks.some((b) => b.scope === "GLOBAL")
        ? "RESTRICTED"
        : this.recovering
          ? "RECOVERING"
          : this.blocks.length
            ? "DEGRADED"
            : "NORMAL";
  }
  private get grantPath() {
    return this.store.db.name + ".local-grant";
  }
  private reference(nonce: string, epoch: number) {
    const s = this.store;
    return digest([
      resolve(s.db.name),
      nonce,
      s.c.binding,
      s.meta.configVersion,
      s.meta.ruleRevision,
      epoch,
    ]);
  }
  arm() {
    const s = this.store;
    check(
      s.c.sim && this.connected && this.latch === "NONE" && !this.recovering,
      "NOT_READY",
    );
    if (s.c.r.authorization === "PERSISTENT") {
      check(s.db.name !== ":memory:", "NOT_READY");
      const nonce = randomUUID();
      writeFileSync(this.grantPath, nonce, { mode: 0o600 });
      s.run(
        "update runtime_state set grant_binding=?,granted_ms=?",
        this.reference(nonce, this.epoch),
        this.now(),
      );
    }
    this.intent = this.armed = true;
  }
  restore(inventory: boolean) {
    const s = this.store,
      r = s.one("select * from runtime_state");
    this.intent = this.armed = false;
    if (
      s.c.r.authorization !== "PERSISTENT" ||
      !r.grant_binding ||
      !inventory ||
      !this.connected ||
      this.latch !== "NONE" ||
      !s.c.sim ||
      !existsSync(this.grantPath)
    )
      return;
    const nonce = readFileSync(this.grantPath, "utf8");
    if (this.reference(nonce, this.epoch - 1) !== r.grant_binding) return;
    this.arm();
  }
  stop(latch = "NONE") {
    this.store.resumeIdentity = "";
    this.sessionIdentity = "";
    this.armed = this.intent = false;
    this.epoch++;
    if (
      this.store.c.r.authorization === "PERSISTENT" &&
      existsSync(this.grantPath)
    )
      unlinkSync(this.grantPath);
    this.store.run(
      "update runtime_state set latch=?,grant_binding=null,connection_epoch=?",
      latch,
      this.epoch,
    );
  }
  disconnect() {
    this.connected = this.armed = false;
    this.epoch++;
    if (this.store.c.r.authorization === "MANUAL") this.intent = false;
  }
  verify(binding: string, inventory: boolean) {
    this.recovering = false;
    this.armed =
      this.connected &&
      this.intent &&
      this.latch === "NONE" &&
      binding === this.store.c.binding &&
      inventory &&
      this.store.c.sim;
    if (!this.armed) this.intent = false;
  }
  allows(keys: string[], op: string, blocks = this.blocks) {
    return !blocks.some(
      (b) =>
        (b.scope === "GLOBAL" || keys.includes(b.scope_key)) &&
        [
          "ALL",
          op,
          "OPEN",
          ...(["WITHDRAW", "DEPOSIT"].includes(op) ? ["READ", "TRANSFER"] : []),
        ].includes(b.operation),
    );
  }
  record(scope: string, key: string, op: string, reason: string, until = 0) {
    const s = this.store,
      r = s.c.r,
      now = this.now(),
      d = r.delayMs[reason];
    const prev = this.blocks.find(
      (b) =>
        b.scope === scope &&
        b.scope_key === key &&
        b.operation === op &&
        b.reason_code === reason,
    );
    const count = (prev?.failures ?? 0) + 1,
      id = prev?.id ?? randomUUID();
    const due = d
      ? Math.max(
          until,
          now +
            Math.round(
              Math.min(
                d[1],
                d[0] *
                  r.backoffFactor ** (count - 1) *
                  (1 + r.jitter * (2 * this.random() - 1)),
              ),
            ),
        )
      : null;
    const policy = d
      ? ["OPEN_TIMEOUT", "SLOW_SERVER"].includes(reason)
        ? "VERIFY"
        : "AUTO"
      : ["ACK_UNKNOWN", "CURSOR_OCCUPIED"].includes(reason)
        ? "MANUAL"
        : "ON_CHANGE";
    s.tx(() => {
      if (prev)
        s.run(
          "update blockages set failures=?,successes=0,epoch=epoch+1,breaker='OPEN',last_ms=?,due_ms=? where id=?",
          count,
          now,
          due,
          id,
        );
      else
        s.run(
          "insert into blockages(id,warehouse_id,scope,scope_key,operation,reason_code,severity,confidence,policy,breaker,first_ms,last_ms,due_ms) values(?,?,?,?,?,?,?,?,?,'OPEN',?,?,?)",
          id,
          s.c.warehouse.id,
          scope,
          key,
          op,
          reason,
          scope === "GLOBAL" ? 4 : scope === "ZONE" ? 3 : d ? 1 : 2,
          d ? "UNKNOWN" : "CONFIRMED",
          policy,
          now,
          now,
          due,
        );
      s.run(
        "insert into blockage_history(blockage_id,event,at_ms) values(?,'OPEN',?)",
        id,
        now,
      );
    });
    return this.blocks.find((b) => b.id === id)!;
  }
  async probe(
    id: string,
    epoch: number,
    read: () => Promise<boolean>,
    changed = false,
  ) {
    const s = this.store,
      b = this.blocks.find((a) => a.id === id),
      t = this.now(),
      r = s.c.r,
      gen = this.epoch;
    this.budget = this.budget.filter(([at]) => t - at < r.windowMs);
    check(
      !this.busy &&
        this.connected &&
        this.latch === "NONE" &&
        b &&
        b.epoch === epoch &&
        b.due_ms !== null &&
        (b.due_ms <= t ||
          (changed &&
            !["PLAYER_ACTIVE", "SLOW_SERVER"].includes(b.reason_code))) &&
        this.budget.reduce((n, a) => n + a[1], 0) <
          (r.windowMs * r.ordinaryProbeBudgetPercent) / 100,
      "STALE_PLAN",
    );
    this.busy = true;
    try {
      const attempt = s.tx(() => {
        s.run("update blockages set breaker='HALF_OPEN' where id=?", id);
        return s.run(
          "insert into recovery_attempts(blockage_id,epoch,trigger_kind,started_ms,result) values(?,?,'READ',?,'RUNNING')",
          id,
          epoch,
          t,
        ).lastInsertRowid;
      });
      const pass = await read().catch(() => false),
        end = this.now();
      if (!s.db.open) return;
      this.budget.push([end, Math.max(1, end - t)]);
      s.tx(() => {
        const stale =
          gen !== this.epoch ||
          !this.blocks.some((a) => a.id === id && a.epoch === epoch);
        s.run(
          "update recovery_attempts set finished_ms=?,result=? where id=?",
          end,
          stale ? "STALE" : pass ? "PASS" : "FAIL",
          attempt,
        );
        if (stale) {
          s.run(
            "update blockages set breaker='OPEN',epoch=epoch+1 where id=? and epoch=? and resolved_ms is null",
            id,
            epoch,
          );
          return;
        }
        if (!pass) {
          this.record(b.scope, b.scope_key, b.operation, b.reason_code);
          return;
        }
        const done = b.successes + 1 >= r.successThreshold;
        s.run(
          "update blockages set successes=successes+1,epoch=epoch+1,breaker=?,resolved_ms=?,due_ms=? where id=?",
          done ? "CLOSED" : "OPEN",
          done ? end : null,
          done ? null : end + 1000,
          id,
        );
        s.run(
          "insert into blockage_history(blockage_id,event,at_ms) values(?,?,?)",
          id,
          done ? "CLOSED" : "PASS",
          end,
        );
      });
    } finally {
      this.busy = false;
    }
  }
}
