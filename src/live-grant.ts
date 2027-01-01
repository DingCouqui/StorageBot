import { createHash, randomUUID } from "node:crypto";
import {
  closeSync,
  openSync,
  readSync,
  statSync,
  existsSync,
  readFileSync,
  mkdirSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { resolve, dirname } from "node:path";
import { digest, type Config } from "./config.js";
import type { Store } from "./store.js";

type Seal = { identity: string; nonce: string; image: string };
const file = (path: string) =>
  resolve(
    homedir(),
    ".storagebot",
    "grants",
    digest(resolve(path)) + ".local-grant",
  );
function image(path: string) {
  const st = statSync(path, { bigint: true });
  const h = createHash("sha256").update(
    [st.dev, st.ino, st.birthtimeNs].join("/"),
  );
  const fd = openSync(path, "r"),
    buffer = Buffer.alloc(65536);
  try {
    for (let n = readSync(fd, buffer); n; n = readSync(fd, buffer))
      h.update(buffer.subarray(0, n));
    return h.digest("hex");
  } finally {
    closeSync(fd);
  }
}
// Consume before opening SQLite. A crash or an intervening open cannot reuse this record.
export function consume(c: Config, path: string) {
  if (c.sim || path === ":memory:") return;
  const local = file(path);
  if (!existsSync(local)) return;
  const raw = readFileSync(local, "utf8");
  unlinkSync(local);
  if (
    c.mode !== "live" ||
    c.r.authorization !== "PERSISTENT" ||
    !existsSync(path) ||
    existsSync(path + "-wal") ||
    existsSync(path + "-journal")
  )
    return;
  try {
    const seal: Seal = JSON.parse(raw);
    if (
      seal.image === image(path) &&
      typeof seal.identity === "string" &&
      typeof seal.nonce === "string"
    )
      return seal;
  } catch {
    return;
  }
}
export function reference(
  path: string,
  seal: Pick<Seal, "identity" | "nonce">,
) {
  return digest(["resident-v1", resolve(path), seal.identity, seal.nonce]);
}
// Called with both process locks held, after scheduling and network operations stop.
export function closeResident(s: Store, identity: string) {
  const path = s.db.name;
  if (
    !identity ||
    s.c.mode !== "live" ||
    s.c.r.authorization !== "PERSISTENT" ||
    path === ":memory:"
  ) {
    s.db.close();
    return;
  }
  const seal = { identity, nonce: randomUUID() };
  try {
    if (
      !s.run(
        "update runtime_state set grant_binding=?,granted_ms=? where latch='NONE' and not exists(select 1 from reservations) and not exists(select 1 from tasks where status in ('RUNNING','WAITING','REVIEW'))",
        reference(path, seal),
        Date.now(),
      ).changes
    )
      return;
    const checkpoint = s.db.pragma("wal_checkpoint(TRUNCATE)") as {
      busy: number;
    }[];
    if (checkpoint[0]?.busy !== 0) return;
    s.db.close();
    if (existsSync(path + "-wal") || existsSync(path + "-journal")) return;
    const local = file(path);
    mkdirSync(dirname(local), { recursive: true, mode: 0o700 });
    writeFileSync(local, JSON.stringify({ ...seal, image: image(path) }), {
      flag: "wx",
      mode: 0o600,
      flush: true,
    });
  } finally {
    if (s.db.open) s.db.close();
  }
}
