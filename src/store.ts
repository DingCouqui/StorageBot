import Database from "better-sqlite3";
import { consume, reference } from "./live-grant.js";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { sqliteTable, text, integer } from "drizzle-orm/sqlite-core";
import { mkdirSync, readFileSync, readdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { check, type Config } from "./config.js";
export const warehouses = sqliteTable("warehouses", {
  id: text().primaryKey(),
  revision: integer().notNull(),
  configVersion: text("config_version").notNull(),
  ruleRevision: integer("rule_revision").notNull(),
  dimension: text().notNull(),
  serverKey: text("server_key").notNull(),
});
export class Store {
  resumeIdentity = "";
  db: Database.Database;
  orm: ReturnType<typeof drizzle>;
  run = (sql: string, ...a: unknown[]) => this.db.prepare(sql).run(...a);
  rows = (sql: string, ...a: unknown[]) =>
    this.db.prepare(sql).all(...a) as Record<string, any>[];
  one = (sql: string, ...a: unknown[]) => this.rows(sql, ...a)[0];
  tx = <T>(fn: () => T) => this.db.transaction(fn).immediate();
  get meta() {
    return this.orm.select().from(warehouses).get()!;
  }
  constructor(
    public c: Config,
    path = ":memory:",
  ) {
    mkdirSync(dirname(path), { recursive: true });
    const old = existsSync(path);
    const seal = consume(c, path);
    this.db = new Database(path);
    this.orm = drizzle(this.db);
    try {
      this.db.exec(
        "pragma foreign_keys=on;pragma busy_timeout=5000;pragma journal_mode=WAL;pragma synchronous=FULL",
      );
      const v = Number(this.db.pragma("user_version", { simple: true })),
        w = c.warehouse;
      check(v <= 5, "DB_VERSION");
      if (v) {
        const m = this.one("select * from warehouses");
        if (m)
          check(
            m.id === w.id &&
              m.server_key === c.binding &&
              m.dimension === w.dimension,
            "WRONG_WORLD",
          );
      }
      for (const f of readdirSync("db")
        .filter((x) => /^00[1-5]_.*sql$/.test(x))
        .sort()
        .slice(v)) {
        if (old) this.backup(path + "." + Date.now() + "." + f + ".sqlite");
        this.db.exec(readFileSync("db/" + f, "utf8"));
      }
      this.tx(() => {
        if (!this.meta)
          this.run(
            "insert into warehouses(id,server_key,dimension,config_version) values(?,?,?,?)",
            w.id,
            c.binding,
            w.dimension,
            c.version,
          );
        check(this.meta.configVersion === c.version, "CONFIG_CHANGED");
        if (!c.sim) {
          const t = Date.now();
          if (
            seal &&
            this.one(
              "select 1 from runtime_state where grant_binding=? and latch='NONE' and auth_policy='PERSISTENT'",
              reference(path, seal),
            )
          )
            this.resumeIdentity = seal.identity;
          this.run(
            "update runtime_state set grant_binding=null,granted_ms=null",
          );
          this.reviewInterrupted(t);
          // A restarted resident must reconcile this transfer before it can accept any new work.
          if (c.mode === "live")
            this.run(
              "update tasks set status='WAITING',recovery_state='RECOVERING',error_code='RESTART',updated_ms=? where kind='TRANSFER' and status='RUNNING' and json_extract(payload_json,'$.driver')='resident-paper-2641-v1' and id in (select task_id from transfers where phase not in ('COMPLETED','CANCELLED','REVIEW'))",
              t,
            );
          this.run(
            "update scan_sessions set state='CANCELLED',finished_ms=? where state='RUNNING'",
            t,
          );
          this.run(
            "update tasks set status='CANCELLED',updated_ms=?,error_code='INTERRUPTED' where status='RUNNING' and kind in ('SCAN','RESCAN') and not exists(select 1 from reservations where task_id=tasks.id)",
            t,
          );
        }
        for (const a of w.zones)
          this.run(
            "insert or ignore into zones values(?,?,?)",
            w.id,
            a.id,
            JSON.stringify(a),
          );
        for (const a of w.rules)
          this.run(
            "insert or ignore into categories values(?,?,?,?,?)",
            w.id,
            a.id,
            a.zone,
            a.priority,
            JSON.stringify(a),
          );
        this.run(
          "update recovery_attempts set result='ABORTED',finished_ms=? where result='RUNNING'",
          Date.now(),
        );
        this.run(
          "update blockages set breaker='OPEN',epoch=epoch+1,successes=0 where breaker='HALF_OPEN'",
        );
        this.run(
          "update containers set sync_state='STALE' where retired_ms is null",
        );
        this.run(
          "update runtime_state set connection_epoch=connection_epoch+1,auth_policy=?,grant_binding=case when ?='PERSISTENT' then grant_binding else null end",
          c.r.authorization,
          c.r.authorization,
        );
        if (
          this.one(
            "select id from tasks where status in ('RUNNING','REVIEW') union select id from survival_actions where state in ('INTENT','REVIEW') union select id from death_cases where phase not in ('CLOSED','VERIFIED')",
          )
        )
          this.run("update runtime_state set latch='REVIEW'");
      });
    } catch (e) {
      this.db.close();
      throw e;
    }
  }
  // A disconnect can race the executor's catch block. Preserve allocations,
  // claims and reservations until physical reconciliation, including on restart.
  reviewInterrupted(now: number) {
    return this.tx(() => {
      const survival = this.run(
        "update survival_actions set state='REVIEW' where state='INTENT'",
      ).changes;
      this.run(
        "update tasks set status='REVIEW',error_code='SURVIVAL_REVIEW',updated_ms=? where kind='RESTOCK' and status='RUNNING' and id in (select id from survival_actions where state='REVIEW')",
        now,
      );
      this.run(
        "update transfers set phase='REVIEW' where phase not in ('COMPLETED','CANCELLED','REVIEW') and exists(select 1 from transfer_steps st where st.task_id=transfers.task_id and (st.confirmed_ms is null or st.after_json is null))",
      );
      this.run(
        "update tasks set status='REVIEW',updated_ms=?,error_code=coalesce(error_code,'ACK_UNKNOWN') where status<>'REVIEW' and id in (select task_id from transfers where phase='REVIEW')",
        now,
      );
      this.run(
        "update orders set status='REVIEW',version=version+1,updated_ms=? where status in ('QUEUED','WAITING','PICKING','DELIVERING','CANCELLING') and id in (select l.order_id from order_lines l join order_allocations h on h.line_id=l.id join transfers t on t.task_id=h.task_id where t.phase='REVIEW')",
        now,
      );
      this.run(
        "update output_claims set state='REVIEW' where released_ms is null and state<>'REVIEW' and order_id in (select id from orders where status='REVIEW')",
      );
      return !!survival || !!this.one("select 1 from transfers where phase='REVIEW' union select 1 from survival_actions where state='REVIEW'");
    });
  }
  backup(path: string) {
    check(!existsSync(path), "BACKUP_EXISTS");
    this.run("vacuum into ?", path);
    const b = new Database(path, { readonly: true });
    try {
      check(
        b.pragma("integrity_check", { simple: true }) === "ok" &&
          !(b.pragma("foreign_key_check") as unknown[]).length,
        "BACKUP_FAILED",
      );
    } finally {
      b.close();
    }
  }
}
