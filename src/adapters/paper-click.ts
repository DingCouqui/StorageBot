import { once } from "node:events";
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
  index: number;
  count: number;
  signal: AbortSignal;
  inspect: (a: Box) => ReturnType<ClickPort["current"]>;
  valid: () => boolean;
}) {
  const { bot, w, db, task, a, take, index, count, signal, inspect, valid } =
    options;
  let seq = options.seq;
  const win = bot.currentWindow,
    cap = a.slots.length;
  check(win && win.inventoryStart === cap && valid(), "WINDOW_MISMATCH");
  const port: ClickPort = {
    current: () => inspect(a),
    valid,
    intent(slot, button, expected, cursor) {
      check(valid() && (slot === index || slot === cap), "REVOKED");
      db.run(
        "insert into transfer_steps values(?,?,?,?,null,?,null)",
        task,
        ++seq,
        take ? "TAKE" : options.returning ? "RETURN" : "PUT",
        w.now(),
        JSON.stringify({
          slot,
          button,
          before: inspect(a),
          expected: snap(expected),
          cursor,
        }),
      );
    },
    async serverObservation(signal) {
      const [p] = await once(bot._client, "window_items", { signal });
      check(
        p.windowId === win.id &&
          p.items.length === cap + 36 &&
          p.carriedItem !== undefined &&
          valid(),
        "ACK_UNKNOWN",
      );
      return structuredClone(inspect(a));
    },
    async clickWindow(slot, mouseButton, mode) {
      check(
        valid() && (slot === index || slot === cap) && mode === 0,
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
  db.run(
    "update transfers set phase=? where task_id=?",
    take ? "WITHDRAWING" : "DEPOSITING",
    task,
  );
  await exact(
    port,
    cap,
    index,
    0,
    count,
    take,
    AbortSignal.any([signal, AbortSignal.timeout(8000)]),
  );

  return seq;
}
