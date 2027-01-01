import { it, expect, afterEach } from "vitest";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { io } from "socket.io-client";
import { App } from "../../src/api.js";
import { config, fixture, read } from "../../src/config.js";
import { World } from "../../src/world.js";
import { Store } from "../../src/store.js";
import { scenario, materials } from "../../src/demo.js";
import { orders, recovery } from "../../src/cases.js";
import { survivalCases } from "../../src/foodCases.js";
const apps: App[] = [];
afterEach(async () => {
  for (const a of apps.splice(0)) {
    await a.io.close();
    a.w.db.db.close();
  }
});
async function start() {
  const w = new World(new Store(config())),
    admin = randomUUID(),
    app = new App(w, { STORAGEBOT_ADMIN_TOKEN: admin });
  w.box("M1").physical[0] = w.stack("minecraft:iron_ingot", 64);
  w.survey();
  apps.push(app);
  app.server.listen(0, "127.0.0.1");
  await once(app.server, "listening");
  const addr = app.server.address();
  if (!addr || typeof addr === "string") throw Error();
  const url = "http://127.0.0.1:" + addr.port;
  async function api(
    path: string,
    body?: unknown,
    token: string = admin,
    key: string = randomUUID(),
    language = "en",
  ) {
    const res = await fetch(url + "/api/v1/" + path, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + token,
        "Idempotency-Key": key,
        "Content-Type": "application/json",
        "Accept-Language": language,
      },
      body: JSON.stringify(body),
    });
    const json = await res.json();
    return {
      ...json,
      status: res.status,
      lang: res.headers.get("content-language"),
    };
  }
  return { w, app, api, url };
}
it("A16 A19 A22 A23 sockets, localized errors, idempotency, auth", async () => {
  const { w, url, api } = await start();
  for (const q of ["铁锭", "Iron Ingot", "iron_ingot", "minecraft:iron_ingot"])
    expect(
      (await api("inventory?q=" + encodeURIComponent(q))).data[0].available,
    ).toBe(64);
  const en = await api("control/pause", {}, "bad"),
    zh = await api("control/pause", {}, "bad", "k", "en;q=0.1,zh;q=1");
  expect(en.code).toBe(zh.code);
  expect(zh.lang).toBe("zh-CN");
  expect(en.message).not.toBe(zh.message);
  expect(en.status).toBe(401);
  expect(w.safety.armed).toBe(true);
  const socket = io(url, { transports: ["websocket"] });
  try {
    await new Promise<void>((resolve) => socket.once("connect", resolve));
    const change = new Promise<void>((resolve) =>
      socket.once("inventory:changed", resolve),
    );
    await api("control/pause", {}, undefined, "key");
    await change;
    const epoch = w.safety.epoch;
    await api("control/pause", {}, undefined, "key", "zh");
    expect(w.safety.epoch).toBe(epoch);
    expect((await api("control/resume", {}, undefined, "key")).status).toBe(
      409,
    );
    await api("control/resume", {});
    expect(w.safety.armed).toBe(false);
  } finally {
    socket.close();
  }
});
it("A33 A34 rule revision and stale preview", async () => {
  const { api, w } = await start(),
    body = {
      items: read("config/custom-items.demo.json").items,
      expectedRuleRevision: 0,
    };
  const preview = () => api("custom-items/preview", body);
  const apply = (previewId: string) =>
    api("custom-items/apply", { expectedRuleRevision: 0, previewId });
  const a = (await preview()).data;
  w.survey();
  expect((await apply(a.previewId)).status).toBe(409);
  const b = (await preview()).data;
  expect((await apply(b.previewId)).status).toBe(200);
  expect((await apply(b.previewId)).status).toBe(409);
  expect(w.safety.armed).toBe(false);
  expect(w.db.rows("select * from rule_history")).toHaveLength(1);
});
it("A59 A61 A62 personal orders and revocation", async () => {
  const { api, app, w } = await start();
  const add = async () => {
    const id = (
      await api("trusted-players", {
        uuid: randomUUID(),
        enabled: true,
        permissions: {
          channels: ["WEB"],
          actions: ["QUERY", "ORDER", "CANCEL_OWN"],
          modes: ["DYNAMIC"],
          fixedLabels: [],
        },
        expires: null,
      })
    ).data.id;
    const token = (
      await api("trusted-players/" + id + "/grants", {}, undefined, id)
    ).data.token;
    expect(
      (await api("trusted-players/" + id + "/grants", {}, undefined, id)).data
        .token,
    ).toBeUndefined();
    return { id, token };
  };
  const a = await add(),
    b = await add(),
    body = {
      mode: "DYNAMIC",
      items: [{ variantId: w.inventory()[0].variantId, count: 5 }],
    };
  const p = (await api("orders/preview", body, a.token)).data;
  expect(w.inventory()[0].reserved).toBe(0);
  const o = await api("orders", { ...body, previewId: p.previewId }, a.token);
  expect(o.status).toBe(202);
  expect((await api("orders", undefined, b.token)).data).toEqual([]);
  expect(
    (
      await api(
        "orders/" + o.data.id + "/cancel",
        { expectedVersion: 1 },
        b.token,
      )
    ).status,
  ).toBe(403);
  const player = w.db.one("select * from trusted_players where id=?", a.id);
  app.orders.trust(
    {
      uuid: player.player_uuid,
      enabled: false,
      expires: null,
      permissions: JSON.parse(player.permissions_json),
      expectedVersion: 1,
    },
    a.id,
  );
  expect((await api("orders", undefined, a.token)).status).toBe(401);
  expect(w.inventory()[0].reserved).toBe(0);
});
it("A17 A26 A27 A56 A57 A60 A66 A67 A76–A78 A80 A85–A90 A92 A96–A99 fixture paths", async () => {
  expect(scenario().moves).toBe(5);
  expect(scenario(true).moves).toBe(2);
  expect(materials()).toBe(13);
  expect(orders()).toHaveLength(fixture("orders").cases.length);
  expect(await recovery()).toHaveLength(6);
  expect(survivalCases()).toHaveLength(20);
}, 30000);
it("A25 A95 bilingual survey, survival and status keep physical state", async () => {
  const { w, api, app } = await start();
  for (const language of ["en-US", "zh-CN"]) {
    const response = await api(
      "survival",
      undefined,
      undefined,
      undefined,
      language,
    );
    expect(response.lang).toBe(language);
    expect(response.data.food).toBe(20);
    expect(response.data.warehouse.enabled).toBe(false);
    expect(JSON.stringify(response.data)).not.toMatch(
      /uuid|token|player_uuid|nbt/i,
    );
  }
  const first = await api("scan", { scope: "all" });
  const second = await api("scan", { scope: "all" });
  expect(first.status).toBe(202);
  expect(second.data.id).toBe(first.data.id);
  await app.tick();
  expect((await api("tasks/" + first.data.id)).data.status).toBe("DONE");
  expect(w.db.rows("select * from transfers")).toHaveLength(0);
});
