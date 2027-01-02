import type { Bot } from "mineflayer";
import type { Store } from "../store.js";
import { snap, type Box, type World } from "../world.js";
import { check } from "../config.js";
import { exact, type ClickPort } from "./mineflayer.js";

// Client-side slot predictions never count as server confirmations.
export async function confirmedPaperLeg(options: {
  bot: Bot;
  w: World;
  db: Store;
  task: string;
  seq: number;
  a: Box;
  take: boolean;
  returning?: boolean;
  restock?: boolean;
  transport?: number;
  index: number;
  count: number;
  signal: AbortSignal;
  inspect: (a: Box) => ReturnType<ClickPort["current"]>;
  valid: () => boolean;
}) {
  const { bot, w, db, task, a, take, index, count, signal, inspect } = options;
  let seq = options.seq;
  const win = bot.currentWindow,
    cap = a.slots.length;
  const valid = () =>
    !signal.aborted &&
    !!win &&
    bot.currentWindow === win &&
    win.inventoryStart === cap &&
    options.valid();
  check(win && valid(), "WINDOW_MISMATCH");
  const transport = options.transport ?? 0;
  check(!take || transport === 0, "CARGO_MISMATCH");
  const bag = cap + (options.restock ? 35 : transport);
  const source = inspect(a).slots[take ? index : bag];
  check(source && (take || source.count === count), "CARGO_MISMATCH");
  const phase = take ? "WITHDRAWING" : "DEPOSITING";
  const action = take ? "TAKE" : options.returning ? "RETURN" : "PUT";
  const variant = source.variantId;
  function recordIntent(data: object) {
    const first = seq === options.seq;
    const origin = take || options.returning;
    const row = db.one("select * from transfers where task_id=?", task);
    check(
      row &&
        row.variant_id === variant &&
        row.planned === count &&
        row.deposited === 0 &&
        row.taken === (take ? 0 : count) &&
        row.phase === (first ? (take ? "PLANNED" : "IN_TRANSIT") : phase) &&
        (origin ? row.src : row.dst) === a.uid &&
        (origin ? row.src_slot : row.dst_slot) === index,
      "STALE_PLAN",
    );
    if (first) {
      const steps = db.rows(
        "select seq,action,confirmed_ms,after_json from transfer_steps where task_id=? order by seq",
        task,
      );
      check(
        (take ? seq === 0 : seq >= 2) &&
          steps.length === seq &&
          steps.every(
            (step, i) =>
              step.seq === i + 1 &&
              step.action === "TAKE" &&
              step.confirmed_ms != null &&
              step.after_json,
          ),
        "ACK_UNKNOWN",
      );
      db.run("update transfers set phase=? where task_id=?", phase, task);
    }
    db.run(
      "insert into transfer_steps values(?,?,?,?,null,?,null)",
      task,
      ++seq,
      action,
      w.now(),
      JSON.stringify(data),
    );
  }
  const port: ClickPort = {
    current: () => inspect(a),
    valid,
    intent(slot, button, expected, cursor) {
      check(valid() && (slot === index || slot === bag), "REVOKED");
      if (options.restock) {
        check(
          db.run(
            `update survival_actions set before_json=json_set(before_json,'$.pending',json(?))
             where id=? and state='INTENT' and kind='RESTOCK' and variant_id=? and planned=?
             and json_extract(before_json,'$.containerId')=? and json_extract(before_json,'$.slot')=?
             and json_extract(before_json,'$.pending') is null
             and coalesce(json_extract(before_json,'$.receipt.seq'),0)=?`,
            JSON.stringify({
              seq: ++seq,
              slot,
              button,
              expected: snap(expected),
              cursor,
            }),
            task,
            variant,
            count,
            a.uid,
            index,
            seq - 1,
          ).changes === 1,
        );
        return;
      }
      db.tx(() =>
        recordIntent({
          slot,
          button,
          before: inspect(a),
          expected: snap(expected),
          cursor,
        }),
      );
    },
    serverObservation(signal) {
      return new Promise((resolve, reject) => {
        const abort = () => {
          bot._client.off("window_items", receive);
          reject(signal.reason);
        };
        // Mineflayer synchronously applies this packet first. Snapshot it before
        // a second packet in the same network read can replace the evidence.
        const receive = (p: {
          windowId: number;
          items: unknown[];
          carriedItem?: unknown;
        }) => {
          signal.removeEventListener("abort", abort);
          try {
            check(
              p.windowId === win.id &&
                p.items.length === cap + 36 &&
                p.carriedItem !== undefined &&
                valid(),
              "ACK_UNKNOWN",
            );
            resolve(structuredClone(inspect(a)));
          } catch (error) {
            reject(error);
          }
        };
        signal.throwIfAborted();
        bot._client.once("window_items", receive);
        signal.addEventListener("abort", abort, { once: true });
      });
    },
    async clickWindow(slot, mouseButton, mode) {
      check(
        valid() && (slot === index || slot === bag) && mode === 0,
        "REVOKED",
      );
      // Request an authoritative full container resync on the actual in-window click.
      // No client slot prediction, outside-window clicks or extra probe clicks.
      bot._client.write("window_click", {
        windowId: win.id,
        stateId: -1,
        slot,
        mouseButton,
        mode,
        changedSlots: [],
        cursorItem: null,
      });
    },
    confirm() {
      check(valid(), "REVOKED");
      if (options.restock) {
        check(
          db.run(
            "update survival_actions set before_json=json_remove(json_set(before_json,'$.receipt',json_extract(before_json,'$.pending')),'$.pending') where id=? and state='INTENT' and json_extract(before_json,'$.pending.seq')=?",
            task,
            seq,
          ).changes === 1,
        );
        return;
      }
      check(
        db.run(
          "update transfer_steps set confirmed_ms=?,after_json=? where task_id=? and seq=? and confirmed_ms is null",
          w.now(),
          JSON.stringify(inspect(a)),
          task,
          seq,
        ).changes === 1,
      );
    },
  };
  await exact(
    port,
    cap,
    index,
    transport,
    count,
    take,
    AbortSignal.any([signal, AbortSignal.timeout(8000)]),
    options.restock,
  );

  return seq;
}
