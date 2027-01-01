import mineflayer from "mineflayer";
import protocol from "minecraft-protocol";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { check } from "../config.js";
import { setTimeout as delay } from "node:timers/promises";

// Opt-in passive profile. No warehouse, authority, credentials or writes.
const host = "127.0.0.1",
  port = 25568,
  version = "26.1";
const base = "D:/Workspace/TEST/";
async function probe() {
  check(process.argv[2] === "--test-26.4.1", "EXPLICIT_TEST_REQUIRED");
  const config = parse(
    readFileSync(base + "ViaProxy-StorageBot/viaproxy.yml", "utf8"),
  );
  check(
    config.frontend["bind-address"] === host + ":" + port &&
      config.backend.address === host + ":25565" &&
      config.backend.version === "26.4.1" &&
      config.backend["auth-method"] === "NONE" &&
      config.proxy["minecraft-account-index"] === -1,
    "PROXY_PROFILE",
  );
  const dir = base + "Paper-26.4.1/";
  const properties = readFileSync(dir + "server.properties", "utf8").split(
    /\r?\n/,
  );
  for (const line of [
    "server-ip=127.0.0.1",
    "server-port=25565",
    "online-mode=false",
  ])
    check(properties.includes(line), "SERVER_PROFILE");
  const username = "StorageBot";
  for (const f of ["ops.json", "banned-players.json"])
    check(
      !JSON.parse(readFileSync(dir + f, "utf8")).some(
        (x: { name: string }) =>
          x.name?.toLowerCase() === username.toLowerCase(),
      ),
      "ACCOUNT_RESTRICTED",
    );
  const server = await protocol.ping({ host, port: 25565, closeTimeout: 5000 });
  check(
    typeof server.version !== "string" &&
      server.version.protocol === 779 &&
      /26\.4\.1/.test(server.version.name),
    "WRONG_BACKEND",
  );
  await protocol.ping({ host, port, version, closeTimeout: 5000 });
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
        console.log(
          JSON.stringify({
            backend: "Paper 26.4.1",
            protocol: 779,
            proxyPort: port,
            client: version,
            dimension: bot.game.dimension,
            health: bot.health,
            food: bot.food,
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
