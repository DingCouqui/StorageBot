import type { Bot } from "mineflayer";
import { Vec3 } from "vec3";
import { setTimeout as delay } from "node:timers/promises";
import { path } from "../space.js";
import { walk, type Pos, type Warehouse } from "../config.js";

const center = (p: Pos) => new Vec3(...p).offset(0.5, 0, 0.5);
const feet = (b: Bot): Pos => [
  b.entity.position.floored().x,
  b.entity.position.floored().y,
  b.entity.position.floored().z,
];

export class Navigation {
  constructor(
    private bot: Bot,
    private wh: Warehouse,
    private floor: (p: Pos) => boolean,
    private guard: () => void,
  ) {}
  private clear(p: Pos) {
    const at = center(p);
    return (
      walk(this.wh, p) &&
      this.floor(p) &&
      !Object.values(this.bot.entities).some(
        (e) =>
          e !== this.bot.entity &&
          e.type === "player" &&
          Math.abs(e.position.y - at.y) < 2 &&
          Math.hypot(e.position.x - at.x, e.position.z - at.z) < 1.1,
      )
    );
  }
  private sight(p: Pos, target: Vec3) {
    const eye = center(p).offset(0, 1.62, 0),
      ray = target.minus(eye);
    if (ray.norm() >= 3.65) return false;
    const hit = this.bot.world.raycast(eye, ray.normalize(), 4);
    return (
      hit &&
      "position" in hit &&
      // Mineflayer can load a different copy of vec3 than the application.
      typeof hit.position === "object" &&
      hit.position !== null &&
      "x" in hit.position &&
      hit.position.x === Math.floor(target.x) &&
      "y" in hit.position &&
      hit.position.y === Math.floor(target.y) &&
      "z" in hit.position &&
      hit.position.z === Math.floor(target.z)
    );
  }
  route(target: Vec3, avoid = new Set<string>()) {
    const start = feet(this.bot);
    return path(
      this.wh,
      start,
      (p) => !avoid.has("stand:" + p) && !!this.sight(p, target),
      (p) => this.clear(p) && !avoid.has(String(p)),
    );
  }
  async approach(target: Vec3, timeout: number, occupied: () => boolean) {
    const bot = this.bot,
      until = Date.now() + timeout,
      avoid = new Set<string>();
    try {
      for (let attempt = 0; attempt < 5 && Date.now() < until; attempt++) {
        this.guard();
        if (occupied()) return false;
        const steps = this.route(target, avoid);
        if (!steps.length) return false;
        let blocked = false;
        for (const step of steps.slice(1)) {
          const goal = center(step);
          let best = Infinity,
            last = Date.now();
          try {
            while (bot.entity.position.distanceTo(goal) > 0.21) {
              this.guard();
              if (Date.now() >= until || occupied() || bot.currentWindow)
                return false;
              const distance = bot.entity.position.distanceTo(goal);
              if (distance < best - 0.035) {
                best = distance;
                last = Date.now();
              }
              if (
                distance > 1.65 ||
                !this.clear(step) ||
                Date.now() - last > 800
              ) {
                blocked = true;
                if (String(feet(bot)) !== String(step)) avoid.add(String(step));
                break;
              }
              await bot.lookAt(goal.offset(0, 1.62, 0), true);
              this.guard();
              if (!this.clear(step) || occupied()) {
                blocked = true;
                break;
              }
              // Slow down before the last few ticks of a one-block approach.
              // Residual velocity must not carry the hitbox across a walk boundary.
              bot.setControlState("sneak", distance < 0.85);
              bot.setControlState("forward", true);
              await delay(45);
            }
          } finally {
            bot.clearControlStates();
          }
          if (blocked) break;
        }
        await delay(180);
        this.guard();
        if (blocked) continue;
        if (occupied() || Date.now() >= until) return false;
        await bot.lookAt(target, true);
        this.guard();
        if (bot.blockAtCursor(4)?.position.equals(target.floored()))
          return true;
        // Exclude a failed stand, but allow movement out of the current cell.
        avoid.add("stand:" + feet(bot));
      }
      return false;
    } finally {
      bot.clearControlStates();
    }
  }
}
