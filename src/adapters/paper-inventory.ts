import { check } from "../config.js";
import { same, type Slots } from "../world.js";

// Player slots 9..44 follow the container in the same order. Only the last
// hotbar slot may be occupied during observation. This grants no food rights.
export function inventoryGuard(initial: Slots, live: boolean) {
  const reserve = initial[35];
  check(
    initial.length === 36 &&
      initial.slice(0, 35).every((item) => item === null) &&
      (reserve === null || (!live && reserve?.recognition === "VANILLA")),
    "BAG",
  );
  const baseline = structuredClone(initial);
  return (actual: Slots) => check(same(actual, baseline), "CARGO");
}
