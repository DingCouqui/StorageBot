import Database from "better-sqlite3";
import { closeResident } from "./live-grant.js";
import { existsSync, mkdirSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createServer } from "node:net";
import { createInterface } from "node:readline";
import { once } from "node:events";
import pino from "pino";
import { check, config, digest, fixture } from "./config.js";
import { World } from "./world.js";
import { Store } from "./store.js";
import { App, locale } from "./api.js";
import { words } from "./requests/index.js";
if (existsSync(".env")) process.loadEnvFile();
const e = process.env,
  args = process.argv.slice(2),
  lang = locale(
    args.includes("--lang")
      ? args[args.indexOf("--lang") + 1]
      : e.STORAGEBOT_DEFAULT_LOCALE,
  ),
  l = words[lang === "zh-CN" ? 0 : 1].ui;
const log = pino({ base: null });
async function main() {
  if (args.includes("--help")) {
    console.log(l.help);
    return;
  }
  if (args[0] === "restore") {
    const [, src, dst] = args;
    check(
      src &&
        dst &&
        existsSync(src) &&
        !existsSync(dst) &&
        !existsSync(dst + "-wal") &&
        !existsSync(dst + "-shm"),
      "RESTORE_PATH",
    );
    const db = new Database(src, { readonly: true, fileMustExist: true });
    try {
      check(
        db.pragma("integrity_check", { simple: true }) === "ok" &&
          !(db.pragma("foreign_key_check") as unknown[]).length &&
          db.pragma("user_version", { simple: true }) === 5,
        "BACKUP_FAILED",
      );
      mkdirSync(dirname(dst), { recursive: true });
      await db.backup(dst);
      const restored = new Database(dst);
      try {
        restored.exec(
          "update runtime_state set grant_binding=null,granted_ms=null,latch=case when latch='NONE' then 'PAUSE' else latch end;update web_grants set revoked_ms=0 where revoked_ms is null",
        );
        check(
          restored.pragma("integrity_check", { simple: true }) === "ok" &&
            !(restored.pragma("foreign_key_check") as unknown[]).length,
          "RESTORE_FAILED",
        );
      } finally {
        restored.close();
      }
      console.log("RESTORED", dst);
    } finally {
      db.close();
    }
    return;
  }
  const c = config(e),
    w = c.warehouse;
  check(
    !e.STORAGEBOT_WEB_HOST || e.STORAGEBOT_WEB_HOST === "127.0.0.1",
    "STORAGEBOT_WEB_HOST",
  );
  if (args[0] === "check") {
    console.log(
      l.valid,
      JSON.stringify({
        mode: c.mode,
        version: c.version,
        containers: w.containers.length,
        survival: !!c.s,
        orders: !!c.o,
      }),
    );
    return;
  }
  mkdirSync(dirname(c.db), { recursive: true });
  const lock = createServer((s) => s.destroy());
  lock.listen(
    40000 +
      (parseInt(digest(resolve(c.db).toLowerCase()).slice(0, 4), 16) % 20000),
    "127.0.0.1",
  );
  await once(lock, "listening");
  const accountLock =
    !c.sim && !["migrate", "backup"].includes(args[0])
      ? createServer((s) => s.destroy())
      : null;
  if (accountLock) {
    const endpoint = digest([
      e.MC_HOST?.toLowerCase(),
      e.MC_PORT,
      e.MC_USERNAME?.toLowerCase(),
    ]);
    accountLock.listen(
      30000 + (parseInt(endpoint.slice(0, 4), 16) % 9000),
      "127.0.0.1",
    );
    await once(accountLock, "listening");
  }
  const db = new Store(c, c.db);
  if (["migrate", "backup"].includes(args[0])) {
    if (args[0] === "backup") {
      mkdirSync("data", { recursive: true });
      const name = "data/backup-" + Date.now() + ".sqlite";
      db.backup(name);
      console.log(name);
    }
    console.log("user_version", db.db.pragma("user_version", { simple: true }));
    db.db.close();
    lock.close();
    return;
  }
  const world = new World(db),
    app = new App(world, e);
  if (c.sim) {
    if (!db.meta.revision) {
      const f = fixture("scenario");
      for (const [label, rows] of Object.entries(f.initial))
        for (const [i, k, n] of rows as [number, string, number][])
          world.box(label).physical[i] = world.stack(k, n);
      for (const ev of f.events)
        if (ev.type === "replace")
          world.box(ev.container).physical[ev.slot] = world.stack(
            ev.item,
            ev.count,
          );
    }
    world.survey();
    if (c.r.authorization === "PERSISTENT")
      world.safety.restore(
        !world.bag && !world.cursor && world.boxes.every((a) => world.fresh(a)),
      );
  }
  const port = Number(e.STORAGEBOT_WEB_PORT ?? 3100);
  app.server.listen(port, "127.0.0.1");
  await once(app.server, "listening");
  console.log(l.started, "http://127.0.0.1:" + port, c.mode);
  let observer;
  if (!c.sim) {
    const { Observer } = await import("./adapters/mineflayer.js");
    observer = new Observer(world, app.life, e);
    observer.start();
  }
  const obs = observer;
  const timer = setInterval(() => {
    app.tick().catch(() => {
      world.safety.armed = false;
      clearInterval(timer);
      log.error({ code: "DB_UNAVAILABLE" });
    });
  }, 500);
  const rl = process.stdin.isTTY
    ? createInterface({
        input: process.stdin,
        output: process.stdout,
        historySize: 0,
      })
    : null;
  rl?.on("line", (line) => {
    const o = app.orders,
      g = world.safety,
      [cmd, a, b] = line.split(" ");
    try {
      if (cmd === "order") {
        if (a === "list")
          console.table(db.rows("select id,status,version from orders"));
        else if (a === "show") {
          const { id, status, version } = o.get(b);
          const target = db.one(
            "select c.label from output_claims a join containers c on c.id=a.container_id where order_id=? order by a.acquired_ms desc limit 1",
            id,
          )?.label;
          console.log({ id, status, version, target });
          console.table(
            db.rows(
              "select v.registry_name as item,l.requested,l.delivered,l.requested-l.delivered as remaining from order_lines l join item_variants v on v.id=l.variant_id where l.order_id=?",
              id,
            ),
          );
          if (target && status === "DELIVERED")
            console.log(
              words[lang === "zh-CN" ? 0 : 1].orders.ready.replace(
                "{box}",
                target,
              ),
            );
        } else if (a === "cancel") o.cancel(b, "admin", o.get(b).version);
        else
          console.log(
            o.submit(
              o.parse(line, "CONSOLE"),
              "admin",
              "CONSOLE",
              crypto.randomUUID(),
            ),
          );
      } else if (cmd === "trust" && a === "list")
        console.table(
          db.rows("select id,enabled,version from trusted_players"),
        );
      else if (cmd === "trust" && a === "grant" && line.endsWith(" CONFIRM"))
        console.log(o.grant(b));
      else if (
        cmd === "trust" &&
        ["add", "update", "remove", "disable"].includes(a) &&
        line.endsWith(" CONFIRM")
      ) {
        if (a === "remove" || a === "disable") {
          const p = db.one("select * from trusted_players where id=?", b);
          o.trust(
            {
              uuid: p.player_uuid,
              expectedVersion: p.version,
              enabled: false,
              expires: null,
              permissions: JSON.parse(p.permissions_json),
            },
            b,
          );
        } else
          console.log(
            o.trust(
              JSON.parse(
                line
                  .split(" ")
                  .slice(a === "add" ? 2 : 3, -1)
                  .join(" "),
              ),
              a === "add" ? undefined : b,
            ),
          );
      } else if (
        cmd === "settle" &&
        line === "settle " + a + " " + b + " CONFIRM"
      ) {
        world.recheckTransfer({ task: a, reason: b });
      } else if (cmd === "recheck" && c.mode === "live") {
        world.recheckTransfer();
        app.queue.add("SCAN");
      } else if (
        cmd === "arm" &&
        !c.sim &&
        a === w.id &&
        b === c.version &&
        world.resident
      ) {
        world.resident.arm();
      } else if (
        cmd === "arm" &&
        c.sim &&
        a === w.id &&
        b === c.version &&
        g.latch === "NONE" &&
        !world.bag &&
        !world.cursor &&
        world.boxes.every((x) => world.fresh(x))
      )
        g.arm();
      else if (["pause", "stop"].includes(cmd)) {
        world.manual = undefined;
        g.stop(g.latch === "REVIEW" ? "REVIEW" : cmd.toUpperCase());
      } else if (cmd === "resume" && ["PAUSE", "STOP"].includes(g.latch))
        g.stop();
      else console.log(l.help);
    } catch {
      console.log(l.failed);
    }
  });
  let exiting = false;
  const close = () => {
    if (exiting) return;
    exiting = true;
    clearInterval(timer);
    const save =
      world.safety.armed &&
      world.resident?.ready() &&
      !world.bag &&
      !world.safety.blocks.length
        ? world.safety.sessionIdentity
        : "";
    world.safety.disconnect();
    obs?.close();
    rl?.close();
    app.io.close(() => {
      try {
        closeResident(db, world.safety.intent ? save : "");
      } catch {
        log.error({ code: "GRANT_NOT_SAVED" });
      } finally {
        accountLock?.close();
        lock.close();
      }
    });
  };
  process.on("SIGINT", close);
  process.on("SIGTERM", close);
  rl?.on("SIGINT", close);
}
main().catch((err) => {
  const msg = err instanceof Error ? err.message : "";
  const field =
    err.issues?.[0]?.path?.join(".") ??
    (/^[\w./]+$/.test(msg) ? msg : "START_FAILED");
  console.error(l?.failed, field);
  process.exit(1);
});
