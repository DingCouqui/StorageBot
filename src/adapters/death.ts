import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { Bot } from "mineflayer";
import { check } from "../config.js";
import { snap, type World } from "../world.js";
import type { Survival } from "../survival/index.js";
import { fields, coords } from "./mineflayer.js";

function capture(w: World, b: Bot) {
  const win = b.currentWindow,
    items = b.inventory.slots.slice();
  if (win)
    items.splice(
      9,
      36,
      ...win.slots.slice(win.inventoryStart, win.inventoryStart + 36),
    );
  items.push((win ?? b.inventory).selectedItem);
  const slots = items.map((x, i) =>
    x
      ? w.stack(
          "minecraft:" + x.name,
          x.count,
          fields(x),
          x.stackSize,
          "death:" + i,
          b.version,
        )
      : null,
  );
  return {
    at: w.now(),
    dimension: b.game.dimension,
    position: coords(b.entity.position),
    food: b.food,
    hp: b.health,
    selected: b.quickBarSlot,
    window: win?.id ?? null,
    slots: snap(slots),
    known:
      slots.length === 47 &&
      slots.every((x) => !x || x.recognition === "VANILLA"),
  };
}
type Snapshot = ReturnType<typeof capture>;
function difference(before: Snapshot, after: Snapshot) {
  const delta = new Map<string, number>();
  for (const s of [before, after])
    for (const item of s.slots)
      if (item) {
        const key = String(item[0]);
        delta.set(
          key,
          (delta.get(key) ?? 0) + Number(item[1]) * (s === before ? 1 : -1),
        );
      }
  return [...delta]
    .filter(([, n]) => n)
    .map(([variant, n]) => ({
      variant,
      qty: Math.abs(n),
      state: n > 0 ? "UNACCOUNTED" : "EXTRA",
    }));
}

// The inspector can read both ends under the death lock. Only the synchronous
// finalizer may post accounting, in the same transaction as VERIFIED.
export type ResumeTicket = { epoch: number; grant: string; task?: string };
export type CargoInspection = {
  task: string;
  grant: string;
  slot: number;
  valid: () => boolean;
  finalize?: () => { outcome: string; quantity: number };
};

function locate(
  before: Snapshot,
  after: Snapshot,
  transfer?: Record<string, any>,
) {
  const main = (s: Snapshot) => s.slots.slice(9, 36);
  const old = main(before),
    now = main(after);
  const fixed = (s: Snapshot) => [...s.slots.slice(0, 9), ...s.slots.slice(36)];
  check(
    JSON.stringify(fixed(before)) === JSON.stringify(fixed(after)),
    "INVENTORY_CHANGED",
  );
  if (!transfer) {
    check(JSON.stringify(old) === JSON.stringify(now), "INVENTORY_CHANGED");
    return 0;
  }
  const target = [transfer.variant_id, transfer.planned];
  const exact = (x: typeof old) => x.filter(Boolean);
  check(
    JSON.stringify(exact(old)) === JSON.stringify(exact(now)) &&
      (!exact(now).length ||
        JSON.stringify(exact(now)) === JSON.stringify([target])),
    "CARGO_MISMATCH",
  );
  return Math.max(0, now.findIndex(Boolean));
}

// One instance per connection. Only a fresh server inventory can establish a baseline.
export class DeathRecovery {
  private last?: Snapshot;
  private synced = false;
  private respawned = false;
  private spawned = false;
  private aliveAgain = false;
  active = false;
  private id = "";
  constructor(
    private w: World,
    private life: Survival,
    private b: Bot,
    private current: () => boolean,
    private inside: () => boolean,
  ) {
    b.on("health", () => {
      if (this.current() && this.active && this.respawned && b.health > 0)
        this.aliveAgain = true;
    });
    b._client.on("window_items", (packet) => {
      if (
        this.current() &&
        packet.windowId === 0 &&
        packet.items.length === 46 &&
        (!this.active || this.respawned)
      )
        this.synced = true;
    });

    b.on("forcedMove", () => {
      if (
        this.current() &&
        this.active &&
        w.db.one(
          "select 1 from death_cases where id=? and phase='RECONCILING'",
          this.id,
        )
      )
        w.safety.stop("REVIEW");
    });
    b.on("respawn", () => {
      if (this.active) {
        if (
          this.current() &&
          this.respawned &&
          w.db.one(
            "select 1 from death_cases where id=? and phase='RECONCILING'",
            this.id,
          )
        )
          w.safety.stop("REVIEW");
        this.spawned = false;
        this.respawned = true;
        this.synced = false;
      }
    });
  }
  sample(confirmedLeg = false) {
    if (
      !this.active &&
      this.synced &&
      this.b.health > 0 &&
      (confirmedLeg || this.w.now() - (this.last?.at ?? 0) >= 200)
    )
      this.last = capture(this.w, this.b);
  }
  spawn() {
    if (!this.active) return false;
    if (this.respawned) this.spawned = true;
    if (this.spawned && this.b.health > 0) this.aliveAgain = true;
    return true;
  }
  fail(reason: string) {
    if (this.id)
      this.w.db.tx(() => {
        const s = this.w.db;
        const changed = s.run(
          "update death_cases set phase='REVIEW',reason=? where id=? and phase not in ('VERIFIED','CLOSED','REVIEW')",
          reason,
          this.id,
        ).changes;
        if (changed) {
          s.run(
            "update tasks set status='REVIEW',error_code=?,updated_ms=? where id=(select task_id from death_cases where id=?) and status in ('RUNNING','WAITING')",
            reason,
            this.w.now(),
            this.id,
          );
          s.run(
            "update transfers set phase='REVIEW' where task_id=(select task_id from death_cases where id=?) and phase not in ('COMPLETED','CANCELLED')",
            this.id,
          );
          s.reviewInterrupted(this.w.now());
        }
      });
    this.life.block = reason;
  }
  async recover(
    grant: string,
    resume: boolean,
    inspect: (proof: CargoInspection) => Promise<void>,
  ) {
    const { w, b, life } = this,
      g = w.safety,
      s = w.db,
      p = w.c.s?.death;
    // Repeated zero-health notifications before a confirmed revival describe
    // one incident. A second death after revival must keep both records.
    if (!this.current() || (this.active && !this.aliveAgain)) return false;
    const repeated = this.active;
    if (repeated) this.fail("REPEATED_DEATH");
    this.aliveAgain = false;
    this.active = true;
    const prior = this.last,
      id = (this.id = randomUUID()),
      connection = g.epoch,
      uuid = b.player?.uuid;
    this.last = undefined;
    this.synced = this.respawned = this.spawned = false;
    const task = s.one(
      "select id,kind,status from tasks where status in ('RUNNING','REVIEW') order by updated_ms desc",
    );
    const transfer = s.one(
      "select * from transfers where phase not in ('COMPLETED','CANCELLED')",
    );
    const step =
      transfer &&
      s.one(
        "select seq,action,confirmed_ms from transfer_steps where task_id=? order by seq desc",
        transfer.task_id,
      );
    const before = {
      prior,
      connection,
      task,
      transfer,
      step,
      shipment:
        transfer &&
        s.one(
          "select json_extract(payload_json,'$.shipment') link from tasks where id=?",
          transfer.task_id,
        )?.link,
      reserve: snap([life.reserve]),
      origin: life.origin,
      bag: snap([w.bag]),
    };
    g.stop("REVIEW");
    const epoch = g.epoch;
    life.block = "DEAD";
    s.tx(() => {
      s.run(
        "insert into death_cases(id,warehouse_id,epoch,died_ms,task_id,phase,before_json) values(?,?,?,?,?,'DEAD',?)",
        id,
        w.c.warehouse.id,
        ++life.epoch,
        w.now(),
        transfer?.task_id ?? task?.id ?? null,
        JSON.stringify(before),
      );
      s.run("update survival_actions set state='REVIEW' where state='INTENT'");
      s.run("update containers set sync_state='STALE',availability='UNLOADED'");
    });
    for (const a of w.boxes) a.ok = false;
    const valid = () =>
      this.current() &&
      g.connected &&
      g.epoch === epoch &&
      g.latch === "REVIEW" &&
      this.id === id &&
      !!uuid &&
      b.player?.uuid === uuid &&
      s.meta.configVersion === w.c.version &&
      s.meta.ruleRevision === w.revision &&
      !g.blocks.some((r) => r.scope === "GLOBAL");
    try {
      check(!repeated, "REPEATED_DEATH");
      check(grant && p?.autoRespawn && valid(), "RESPAWN_NOT_AUTHORIZED");
      const deadline = w.now() + p.respawnTimeoutMs;
      await delay(250);
      check(valid(), "INTERRUPTED");
      if (!this.respawned && b.health <= 0) {
        check(
          s.run(
            "update death_cases set phase='RESPAWNING',respawn_intent_ms=? where id=? and phase='DEAD' and respawn_intent_ms is null",
            w.now(),
            id,
          ).changes === 1,
        );
        b.respawn();
      }
      const stable = async (until: number, landing = false) => {
        let key = "",
          since = 0;
        while (w.now() < until) {
          await delay(150);
          check(valid(), "INTERRUPTED");
          if (
            !this.spawned ||
            !this.synced ||
            !b.entity?.position ||
            b.health <= 0
          )
            continue;
          const pos = coords(b.entity.position),
            here = JSON.stringify([b.game.dimension, pos]);
          if (here !== key) {
            key = here;
            since = w.now();
          }
          if (
            !b.entity.onGround ||
            b.oxygenLevel < 20 ||
            this.life.danger ||
            !b.blockAt(b.entity.position) ||
            !b.blockAt(b.entity.position.offset(0, -1, 0)) ||
            b.currentWindow ||
            b.inventory.selectedItem
          ) {
            since = w.now();
            continue;
          }
          if (
            landing &&
            (!this.inside() ||
              Math.hypot(...pos.map((n, i) => n - p.home.expectedLanding[i])) >
                p.home.radius)
          )
            continue;
          if (
            w.now() - since >= 1500 &&
            w.now() - life.hurt >= life.profile.health.stableMs &&
            b.health >= 18
          )
            return;
        }
        throw Error("LOCATION_TIMEOUT");
      };
      while (!this.spawned && w.now() < deadline) {
        await delay(100);
        check(valid(), "INTERRUPTED");
      }
      check(this.spawned, "RESPAWN_TIMEOUT");
      s.run("update death_cases set phase='LOCATING' where id=?", id);
      await stable(deadline);
      check(valid(), "INTERRUPTED");
      if (!this.inside()) {
        const dimension =
          "minecraft:" + String(b.game.dimension).replace(/^minecraft:/, "");
        check(
          p.home.enabled && p.home.allowedFrom.includes(dimension),
          "OUTSIDE_WAREHOUSE",
        );
        check(
          s.run(
            "update death_cases set phase='RETURNING',home_intent_ms=? where id=? and phase='LOCATING' and home_intent_ms is null",
            w.now(),
            id,
          ).changes === 1,
        );
        b.chat("/home");
        await stable(w.now() + p.home.timeoutMs, true);
      }
      check(valid() && this.inside(), "INTERRUPTED");
      s.run("update death_cases set phase='RECONCILING' where id=?", id);
      const after = capture(w, b),
        changes = prior ? difference(prior, after) : [];
      // A death inventory clear may precede the health packet. Do not
      // silently downgrade an established in-transit obligation to empty.
      const receipt =
        step?.action === "TAKE" && step.confirmed_ms != null
          ? JSON.parse(
              s.one(
                "select after_json from transfer_steps where task_id=? and seq=?",
                transfer.task_id,
                step.seq,
              ).after_json ?? "null",
            )
          : null;
      const taken = receipt?.slots?.at(-36);
      if (
        (transfer?.phase === "IN_TRANSIT" ||
          transfer?.phase === "WITHDRAWING") &&
        receipt &&
        !receipt.cursor &&
        taken?.variantId === transfer.variant_id &&
        taken?.count === transfer.planned &&
        after.known
      ) {
        const carried = after.slots.reduce(
          (qty, item, i) =>
            qty +
            (i !== 44 && item && item[0] === transfer.variant_id
              ? Number(item[1])
              : 0),
          0,
        );
        const missing = transfer.planned - carried;
        if (missing > 0) {
          const previous = changes.find(
            (x) =>
              x.variant === transfer.variant_id && x.state === "UNACCOUNTED",
          );
          if (previous) previous.qty = Math.max(previous.qty, missing);
          else
            changes.push({
              variant: transfer.variant_id,
              qty: missing,
              state: "UNACCOUNTED",
            });
        }
      }
      s.run(
        "update death_cases set after_json=? where id=?",
        JSON.stringify({ after, changes }),
        id,
      );
      check(
        prior?.known &&
          after.known &&
          prior.at >=
            s.one("select died_ms from death_cases where id=?", id).died_ms -
              1500,
        "NO_BASELINE",
      );
      check(!changes.some((x) => x.state === "UNACCOUNTED"), "UNACCOUNTED");
      check(
        !changes.length && !prior.slots.at(-1) && !after.slots.at(-1),
        "INVENTORY_CHANGED",
      );
      const slot = locate(prior, after, transfer);
      check(
        !s.one(
          "select 1 from survival_actions where state in ('INTENT','REVIEW') union select 1 from death_cases where id<>? and phase not in ('CLOSED','VERIFIED') union select 1 from tasks where status in ('RUNNING','REVIEW') and id<>?",
          id,
          transfer?.task_id ?? "",
        ),
        "PENDING_WORK",
      );
      check(
        JSON.stringify(after.slots[44]) ===
          JSON.stringify(snap([life.reserve])[0]),
        "RESERVE_CHANGED",
      );
      let proof: CargoInspection | undefined;
      if (transfer) {
        check(
          step?.confirmed_ms != null && transfer.phase !== "REVIEW" && !w.busy,
          "ACK_UNKNOWN",
        );
        const deadline =
          w.now() +
          4 *
            (w.c.timing.movementTimeoutMs +
              w.c.timing.interactionTimeoutMs +
              3000);
        proof = {
          task: transfer.task_id,
          grant,
          slot,
          valid: () =>
            valid() &&
            w.now() < deadline &&
            this.inside() &&
            this.synced &&
            this.spawned,
        };
        w.busy = true;
        try {
          await inspect(proof);
        } finally {
          if (this.id === id && this.current()) w.busy = false;
        }
        check(
          proof.valid() &&
            proof.finalize &&
            !b.currentWindow &&
            JSON.stringify(capture(w, b).slots) === JSON.stringify(after.slots),
          "INVENTORY_CHANGED",
        );
      } else
        check(
          !prior.window &&
            !w.bag &&
            !task &&
            !s.one("select 1 from reservations"),
          "PENDING_WORK",
        );
      check(
        valid() &&
          this.inside() &&
          b.health >= 18 &&
          !life.danger &&
          w.now() - life.hurt >= life.profile.health.stableMs,
        "INTERRUPTED",
      );
      s.tx(() => {
        const recovery = proof?.finalize?.();
        check(
          s.run(
            "update death_cases set phase='VERIFIED',after_json=? where id=? and phase='RECONCILING'",
            JSON.stringify({
              after,
              changes,
              recovery: recovery && {
                ...recovery,
                slot: recovery.outcome === "IN_TRANSIT" ? slot + 9 : null,
              },
            }),
            id,
          ).changes === 1,
          "STALE_PLAN",
        );
      });
      g.stop();
      const ticket: ResumeTicket | undefined =
        resume &&
        p.resumeAfterVerifiedDeath &&
        b.food === 20 &&
        !g.blocks.length
          ? {
              epoch: g.epoch,
              grant,
              task: w.bag ? transfer?.task_id : undefined,
            }
          : undefined;
      this.active = false;
      life.block = "";
      return { ticket };
    } catch (err) {
      if (this.id === id && this.current())
        this.fail(
          err instanceof Error && /^[A-Z_]+$/.test(err.message)
            ? err.message
            : "DEATH_REVIEW",
        );
      return false;
    }
  }
}
