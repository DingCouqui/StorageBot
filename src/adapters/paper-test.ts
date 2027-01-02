import mineflayer from "mineflayer";
import { check } from "../config.js";
import { setTimeout as delay } from "node:timers/promises";
import { testEndpoint } from "./paper-endpoint.js";
async function probe() {
  check(process.argv[2] === "--test-26.4.1", "EXPLICIT_TEST_REQUIRED");
  const { host, port, version, username } = await testEndpoint();
  const bot = mineflayer.createBot({
    host,
    port,
    version,
    username,
    auth: "offline",
    respawn: false,
    physicsEnabled: false,
    hideErrors: true,
    logErrors: false,
  });
  let failure = "",
    spawned = false,
    observed = false,
    actions = 0;
  bot.on("error", () => void (failure = "CONNECTION_ERROR"));
  bot.once("kicked", () => void (failure = "KICKED"));
  bot.once("end", () => {
    failure ||= "DISCONNECTED";
  });
  bot.once("death", () => void (failure = "DEAD"));
  bot.once("spawn", () => void (spawned = true));
  bot.on("health", () => void (observed = true));
  const write = bot._client.write.bind(bot._client);
  bot._client.write = (name, payload) => {
    if (
      /^(window_click|block_place|block_dig|use_item|held_item_slot|set_creative_slot|chat|chat_command|chat_message|use_entity|pick_item)$/.test(
        name,
      )
    ) {
      actions++;
      failure = "PROHIBITED_ACTION";
      return;
    }
    write(name, payload);
  };
  const start = Date.now();
  let stable = 0;
  try {
    while (Date.now() - start < 35000) {
      await delay(200);
      check(!failure, failure);
      if (
        !spawned ||
        !observed ||
        !bot.entity ||
        !bot.blockAt(bot.entity.position)
      ) {
        stable = 0;
        continue;
      }
      check(
        bot.version === version &&
          bot.game.dimension === "overworld" &&
          bot.health > 0 &&
          bot.food >= 0 &&
          bot.food <= 20,
        "INVALID_OBSERVATION",
      );
      stable ||= Date.now();
      if (Date.now() - stable >= 10000) {
        const nearby =
          process.argv[3] === "--nearby"
            ? {
                feet: bot.entity.position.floored().toArray(),
                transportOccupied: bot.inventory.slots
                  .slice(9, 36)
                  .filter(Boolean).length,
                handsOccupied: Boolean(bot.heldItem || bot.inventory.slots[45]),
                cursorOccupied: Boolean(bot.inventory.selectedItem),
                containers: bot
                  .findBlocks({
                    matching: ["chest", "barrel"].map(
                      (name) => bot.registry.blocksByName[name].id,
                    ),
                    maxDistance: 16,
                    count: 32,
                  })
                  .map((p) => {
                    const b = bot.blockAt(p)!;
                    return {
                      at: p.toArray(),
                      kind: b.name,
                      half: b.getProperties().type,
                      visible: bot.canSeeBlock(b),
                      distance: +bot.entity.position
                        .offset(0, 1.62, 0)
                        .distanceTo(p.offset(0.5, 0.5, 0.5))
                        .toFixed(2),
                    };
                  }),
              }
            : undefined;
        console.log(
          JSON.stringify({
            nearby,
            backend: "Paper 26.4.1",
            protocol: 779,
            proxyPort: port,
            client: version,
            dimension: bot.game.dimension,
            health: bot.health,
            food: bot.food,
            occupiedSlots: bot.inventory.slots.flatMap((item, slot) =>
              item && slot >= 9 && slot < 45
                ? [{ slot, count: item.count }]
                : [],
            ),
            stableMs: Date.now() - stable,
            actions,
          }),
        );
        return;
      }
    }
    throw Error("TIMEOUT");
  } finally {
    bot.end();
  }
}
probe().catch((e) => {
  console.error(
    /^[A-Z_]+$/.test(e.message) ? e.message : "TEST_CONNECTION_FAILED",
  );
  process.exitCode = 1;
});
