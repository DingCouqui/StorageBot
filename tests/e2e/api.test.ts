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
    method = body ? "POST" : "GET",
  ) {
    const res = await fetch(url + "/api/v1/" + path, {
      method,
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
  expect((await api("orders/" + o.data.id, undefined, b.token)).status).toBe(
    404,
  );
  const own = (await api("orders/" + o.data.id, undefined, a.token)).data;
  expect(own.lines[0]).toMatchObject({
    baseId: "minecraft:iron_ingot",
    requested: 5,
    reserved: 5,
    inTransit: 0,
    delivered: 0,
    remaining: 5,
  });
  expect(own).not.toHaveProperty("owner_key");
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

it("M5 overview counts every observed variant beyond the inventory page limit", async () => {
  const { api, w } = await start();
  let n = 0;
  for (const b of w.boxes) {
    if (b.id === "FOOD-01") continue;
    for (let i = 0; i < b.slots.length && n < 205; i++) {
      b.physical[i] = w.stack("minecraft:paper", 1, { customModelData: ++n });
    }
  }
  w.survey();
  expect(n).toBe(205);
  const inventory = await api("inventory?limit=200&expand=variant");
  expect(inventory.data).toHaveLength(200);
  expect(inventory.total).toBe(n);
  const summary = await api("overview");
  expect(summary.data.totals).toMatchObject({ observed: n, available: 0 });
  expect(summary.data.boxes).toHaveLength(w.boxes.length);
  expect(summary.data.boxes[0]).not.toHaveProperty("slots");
});

it("M5 A36 A44 A48 blockage filters, history, protected recheck and resolved records", async () => {
  const { w, api, app } = await start();
  const box = w.box("M1"),
    g = w.safety;
  const deny = g.record("CONTAINER", box.uid, "WITHDRAW", "PERMISSION_DENIED");
  const timeout = g.record("CONTAINER", box.uid, "OPEN", "OPEN_TIMEOUT");
  const route = (id: string) => "blockages/" + id;
  const checkPath = route(timeout.id) + "/recheck";
  const request = { expectedEpoch: timeout.epoch };
  expect((await api("blockages", undefined, "invalid")).status).toBe(401);
  const list = await api(
    "blockages?scope=CONTAINER&operation=WITHDRAW&severity=2&breaker=OPEN",
  );
  expect(list.data).toHaveLength(1);
  expect(list.data[0]).toMatchObject({ target: "M1", recheck: "ON_CHANGE" });
  expect(
    (await api(route(deny.id) + "/recheck", { expectedEpoch: deny.epoch }))
      .status,
  ).toBe(409);
  expect((await api(route(timeout.id))).data.recheck).toBe("COOLDOWN");
  expect((await api(checkPath, request)).status).toBe(409);
  w.db.run("update blockages set due_ms=0 where id=?", timeout.id);
  expect((await api(route(timeout.id))).data.recheck).toBe("READY");
  expect((await api(checkPath, { expectedEpoch: 0 })).status).toBe(409);
  expect((await api(checkPath, request, undefined, "retry")).status).toBe(202);
  expect((await api(checkPath, request, undefined, "retry", "zh")).status).toBe(
    202,
  );
  expect(app.queue.length).toBe(1);
  await app.tick();
  const first = (await api(route(timeout.id))).data;
  expect(first.successes).toBe(1);
  expect(first.history.map((x: { event: string }) => x.event)).toEqual([
    "PASS",
    "OPEN",
  ]);
  w.db.run("update blockages set due_ms=0 where id=?", timeout.id);
  expect((await api(checkPath, request)).status).toBe(409);
  await app.tick();
  expect((await api("blockages?breaker=CLOSED")).data[0]).toMatchObject({
    id: timeout.id,
    recheck: "CLOSED",
  });
  expect((await api("blockages")).total).toBe(1);
  expect(g.allows([box.uid], "WITHDRAW")).toBe(false);
  expect(w.db.rows("select * from transfer_steps")).toHaveLength(0);
});

it("M5 A33 A34 preview counts protected matches and cannot publish across reservations or config changes", async () => {
  const { w, api } = await start();
  const a = w.box("IN");
  a.physical[0] = w.stack("minecraft:paper", 3, { customModelData: 42 });
  w.scan(a);
  const body = {
    expectedRuleRevision: 0,
    items: [
      {
        id: "custom:paper_test",
        baseId: "minecraft:paper",
        category: null,
        policy: "READ_ONLY",
        names: { "zh-CN": "测试纸", "en-US": "Sample paper" },
        rules: [
          {
            id: "match_test",
            priority: 1,
            enabled: true,
            match: { customModelData: 42 },
          },
        ],
      },
    ],
  };
  const preview = async () => (await api("custom-items/preview", body)).data;
  const publish = (previewId: string) =>
    api("custom-items/apply", { previewId, expectedRuleRevision: 0 });
  const first = await preview();
  expect(first).toMatchObject({
    affected: 3,
    restrictions: { READ_ONLY: 3 },
    permissions: 0,
  });
  const original = w.c.version;
  w.c.version = "changed";
  expect((await publish(first.previewId)).status).toBe(409);
  w.c.version = original;
  const task = (await api("scan", { scope: "all" })).data.id;
  const second = await preview();
  w.db.run(
    "insert into reservations values(?,?,?)",
    a.uid,
    task,
    w.now() + 60000,
  );
  expect((await publish(second.previewId)).status).toBe(409);
  expect(w.revision).toBe(0);
  expect(w.safety.armed).toBe(true);
  expect(w.db.rows("select * from rule_history")).toHaveLength(0);
});

it("M5 A61 A62 trust search, stale edits, expiry and private socket revocation", async () => {
  const { api, url } = await start();
  const uuid = randomUUID();
  const player = {
    uuid,
    enabled: true,
    expires: null,
    permissions: {
      channels: ["WEB"],
      actions: ["QUERY"],
      modes: [],
      fixedLabels: [],
    },
  };
  const id = (await api("trusted-players", player)).data.id;
  const path = "trusted-players/" + id;
  const patch = (expectedVersion: number, expires: number | null) =>
    api(
      path,
      { ...player, expectedVersion, expires },
      undefined,
      undefined,
      "en",
      "PATCH",
    );
  const grant = (expectedVersion: number) =>
    api(path + "/grants", { expectedVersion });
  expect(
    (await api("trusted-players?q=" + uuid.toUpperCase())).data[0],
  ).toMatchObject({ id, canGrant: true, version: 1 });
  expect((await api("trusted-players?q=" + randomUUID())).total).toBe(0);
  const token = (await grant(1)).data.token;
  expect((await api("trusted-players/options", undefined, token)).status).toBe(
    401,
  );
  const socket = io(url, {
    transports: ["websocket"],
    auth: { token },
    reconnection: false,
  });
  try {
    await new Promise<void>((resolve) => socket.once("connect", resolve));
    const disconnect = new Promise<string>((resolve) =>
      socket.once("disconnect", resolve),
    );
    expect((await patch(1, 1)).status).toBe(200);
    expect(await disconnect).toBe("io server disconnect");
    expect((await api("orders", undefined, token)).status).toBe(401);
    expect((await patch(1, null)).status).toBe(409);
    expect((await grant(1)).status).toBe(409);
    expect((await grant(2)).status).toBe(403);
    expect((await api("trusted-players")).data[0]).toMatchObject({
      canGrant: false,
      expired: true,
      version: 2,
      grants: [],
    });
    expect((await patch(2, null)).status).toBe(200);
    expect((await grant(3)).data.token).toBeTruthy();
    expect((await api("orders", undefined, token)).status).toBe(401);
  } finally {
    socket.close();
  }
});
