import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { setTimeout as delay } from "node:timers/promises";
import { check, walk, type Pos, type Warehouse } from "../config.js";
import { halves, path } from "../space.js";
import { coords } from "./mineflayer.js";

export const stand: Pos = [9, -60, 2];
export const rightHalf: Pos = [10, -60, 4];
export function pairTopology(bot: Bot, w: Warehouse) {
  const lookup = (at: Pos) => {
    const block = bot.blockAt(new Vec3(...at));
    if (!block) return;
    const p = block.getProperties();
    return {
      at,
      kind: block.name,
      type: String(p.type),
      facing: String(p.facing),
    };
  };
  const first = lookup([9, -60, 4]),
    second = lookup(rightHalf),
    single = lookup([9, -60, 0]);
  check(
    first && second && single?.kind === "chest" && single.type === "single",
    "MISSING_CHEST",
  );
  const pair = halves(w, first, lookup);
  check(
    pair.length === 2 &&
      String(pair[1]) === String(rightHalf) &&
      String(halves(w, second, lookup)) === String(pair),
    "DOUBLE_MISMATCH",
  );
  for (const p of [...pair, single.at])
    check(
      bot.blockAt(new Vec3(...p).offset(0, 1, 0))?.name === "air",
      "LID_OBSTRUCTED",
    );
  return pair;
}
export function occupied(bot: Bot) {
  return Object.values(bot.entities).some(
    (x) =>
      x !== bot.entity &&
      x.type === "player" &&
      [[9, -60, 0], [9, -60, 4], rightHalf].some(
        (p) =>
          x.position.distanceTo(new Vec3(p[0] + 0.5, p[1] + 0.5, p[2] + 0.5)) <=
          5,
      ),
  );
}
export async function travel(
  bot: Bot,
  w: Warehouse,
  to: Pos,
  signal: AbortSignal,
) {
  const clear = (p: Pos) => {
    const v = new Vec3(...p);
    return (
      bot.blockAt(v.offset(0, -1, 0))?.name === "grass_block" &&
      [0, 1].every((y) => bot.blockAt(v.offset(0, y, 0))?.name === "air")
    );
  };
  const route = path(
    w,
    coords(bot.entity.position),
    (p) => String(p) === String(to),
    clear,
    signal,
  );
  check(route.length > 0 && route.length <= 7, "NO_ROUTE");
  const until = Date.now() + 12000;
  function guard() {
    signal.throwIfAborted();
    const pos = bot.entity.position;
    check(
      Date.now() < until &&
        bot.game.dimension === "overworld" &&
        bot.health === 20 &&
        bot.food === 20 &&
        !bot.currentWindow &&
        !bot.inventory.selectedItem &&
        !occupied(bot) &&
        pos.y === -60,
      "STOP_MOVEMENT",
    );
    for (const x of [-0.3, 0.3])
      for (const z of [-0.3, 0.3]) {
        const p = coords(pos.offset(x, 0, z));
        check(walk(w, p) && clear(p), "OUT_OF_BOUNDS");
      }
  }
  for (const p of route) {
    const at = new Vec3(...p).offset(0.5, 0, 0.5);
    try {
      guard();
      while (bot.entity.position.distanceTo(at) > 0.32) {
        guard();
        check(
          clear(p) && bot.entity.position.distanceTo(at) < 1.7,
          "PATH_BLOCKED",
        );
        await bot.lookAt(at.offset(0, 1.62, 0), true);
        guard();
        bot.setControlState("forward", true);
        await delay(40);
      }
    } finally {
      bot.clearControlStates();
    }
    await delay(290);
    guard();
    check(String(coords(bot.entity.position)) === String(p), "STEP_FAILED");
  }
  console.log("PATH", route.map((p) => p.join(",")).join(" -> "));
}
