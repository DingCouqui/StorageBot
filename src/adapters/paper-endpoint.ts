import protocol from "minecraft-protocol";
import { readFileSync } from "node:fs";
import { parse } from "yaml";
import { check } from "../config.js";
const host = "127.0.0.1",
  port = 25568,
  version = "26.1";
const base = "D:/Workspace/TEST/";
export async function testEndpoint() {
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
  return { host, port, version, username };
}
