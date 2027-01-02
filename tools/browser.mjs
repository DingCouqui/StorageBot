import { chromium } from "playwright-core";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { App } from "../dist/src/api.js";
import { config } from "../dist/src/config.js";
import { Store } from "../dist/src/store.js";
import { World } from "../dist/src/world.js";
const w = new World(new Store(config())),
  token = randomUUID();
w.box("M1").physical[0] = w.stack("minecraft:iron_ingot", 64);
w.survey();
const app = new App(w, { STORAGEBOT_ADMIN_TOKEN: token });
app.server.listen(0, "127.0.0.1");
await once(app.server, "listening");
const url = "http://127.0.0.1:" + app.server.address().port;
app.env.STORAGEBOT_WEB_PORT = String(app.server.address().port);
let browser;
try {
  browser = await chromium.launch({
    channel: process.platform === "win32" ? "msedge" : "chrome",
    headless: true,
    args: ["--disable-background-networking"],
  });
  const page = await browser.newPage({ locale: "en-US" });
  page.setDefaultTimeout(5000);
  const errors = [];
  page.on("pageerror", (err) => errors.push(err));
  page.on("dialog", (d) => d.accept());
  await page.route("**/*", (r) =>
    r.request().url().startsWith(url) ? r.continue() : r.abort(),
  );
  await page.goto(url);
  const click = async (text) =>
    page.getByRole("button", { name: text, exact: true }).first().click();
  await click("Inventory");
  await page.locator(".search").fill("铁锭");
  await page.getByText("Iron Ingot", { exact: true }).waitFor();
  await page.locator("header select").selectOption("zh-CN");
  await page.getByText("铁锭", { exact: true }).waitFor();
  if ((await page.locator(".search").inputValue()) !== "铁锭")
    throw Error("filter");
  await page.reload();
  await click("库存");
  await page.locator("header input").fill(token);
  await page.locator("header button").click();
  await page.locator("tbody tr button").last().click();
  await page.locator("nav button").nth(4).click();
  await page
    .locator("main section.bar")
    .last()
    .locator("button")
    .first()
    .click();
  await page.locator("button.primary").click();
  await page.locator("tbody tr").first().waitFor();
  await app.tick();
  await app.tick();
  if (w.box("OUT2").physical[0]?.count !== 1) throw Error("order");
  console.log("PASS Edge language, search, grant, preview, order");
  w.safety.record(
    "CONTAINER",
    w.box("M1").uid,
    "WITHDRAW",
    "PERMISSION_DENIED",
  );
  const timeout = w.safety.record(
    "CONTAINER",
    w.box("W1").uid,
    "OPEN",
    "OPEN_TIMEOUT",
  );
  w.db.run("update blockages set due_ms=0 where id=?", timeout.id);
  await click("阻断管理");
  await page.getByText("权限被拒绝", { exact: true }).waitFor();
  await page.locator('select[name="operation"]').selectOption("WITHDRAW");
  await page
    .getByText("开箱超时", { exact: true })
    .waitFor({ state: "hidden" });
  if (await page.getByRole("button", { name: "请求复核" }).count())
    throw Error("Permission recheck exposed");
  await click("详情");
  await page
    .locator("aside")
    .getByText(/禁止试写/)
    .waitFor();
  await page.locator("header select").selectOption("en-US");
  await page
    .locator("aside")
    .getByText(/Do not test writes/)
    .waitFor();
  await page.locator("aside button").first().click();
  await page.locator('select[name="operation"]').selectOption("OPEN");
  await Promise.all([
    page.waitForResponse(
      (r) =>
        r.url().endsWith("/blockages/" + timeout.id + "/recheck") &&
        r.status() === 202,
    ),
    click("Request verification"),
  ]);
  await page.locator("header button").click();
  await page.locator("tbody tr").waitFor({ state: "hidden" });
  if (errors.length) throw errors[0];
  console.log(
    "PASS Edge blockage filters, bilingual guidance, read-only recheck, identity reset",
  );
  const input = w.box("IN");
  input.physical[0] = w.stack("minecraft:paper", 3, { customModelData: 42 });
  w.scan(input);
  await page.locator("header input").fill(token);
  await page.locator("header button").click();
  await click("Unrecognized items");
  await page.locator(".search").fill("");
  await click("Create rule");
  await page.locator('[name="name-zh"]').fill("测试纸");
  await page.locator('[name="name-en"]').fill("Sample paper");
  await click("Add to draft");
  await page.locator("button").filter({ hasText: "Refresh" }).first().click();
  await click("Preview matches");
  await page.getByText(/Not movable.*Read only.*3/).waitFor();
  if (w.revision !== 0) throw Error("Preview mutated rules");
  await click("Publish rules");
  await page.getByText(/Rule draft.*1/).waitFor();
  if (
    w.revision !== 1 ||
    input.slots[0].movable ||
    input.slots[0].recognition !== "MATCHED"
  )
    throw Error("Rule publication");
  if (errors.length) throw errors[0];
  console.log(
    "PASS Edge draft persistence, preview and read-only rule publication",
  );
  await click("Orders");
  await click("Details");
  await page
    .locator("aside")
    .getByText("Iron Ingot", { exact: true })
    .waitFor();
  const progress = page.locator("aside progress");
  if (
    (await progress.getAttribute("value")) !== "1" ||
    (await progress.getAttribute("max")) !== "1"
  )
    throw Error("Delivered units");
  await page.locator("aside button").first().click();
  await click("Tasks");
  await page
    .locator("tbody tr")
    .filter({ hasText: "Order" })
    .first()
    .getByRole("button", { name: "Details" })
    .click();
  await page
    .locator(".receipts")
    .getByText(/Withdraw.*1.*1/)
    .waitFor();
  await page
    .locator(".receipts")
    .getByText(/Deposit.*1.*1/)
    .waitFor();
  await page.locator("aside button").first().click();
  await page.setViewportSize({ width: 390, height: 844 });
  await click("Trusted players");
  await click("Add trusted player");
  const uuid = randomUUID();
  const form = page.locator(".trust-form");
  await form.locator('[name="uuid"]').fill(uuid);
  if (await form.evaluate((el) => el.scrollWidth > el.clientWidth + 1))
    throw Error("Mobile editor overflow");
  await form.locator('[value="ORDER"]').check();
  await form.locator('[value="FIXED"]').check();
  await form.locator('[value="OUT"]').check();
  await form.locator('[name="limited"]').check();
  await form.locator('[value="iron"]').check();
  await form.locator('[name="maxUnits"]').fill("12");
  await form.locator('[name="expires"]').fill("2099-01-01T12:00");
  await page.locator("header select").selectOption("zh-CN");
  if ((await form.locator('[name="uuid"]').inputValue()) !== uuid)
    throw Error("Draft lost");
  await page.locator("header select").selectOption("en-US");
  await click("Save");
  await page.getByText(uuid, { exact: true }).waitFor();
  const player = w.db.one(
    "select * from trusted_players where player_uuid=?",
    uuid,
  );
  const rights = JSON.parse(player.permissions_json);
  if (
    player.expires_ms !== Date.UTC(2099, 0, 1, 12) ||
    rights.maxUnits !== 12 ||
    rights.categories.join() !== "iron" ||
    rights.fixedLabels.join() !== "OUT"
  )
    throw Error("Trust form");
  await page.locator(".search").fill(uuid.slice(0, 10));
  await click("Issue web access");
  await click("Hide token");
  await click("Edit");
  await form.locator('[name="enabled"]').uncheck();
  await click("Save");
  await page.getByText("Disabled", { exact: true }).waitFor();
  if (w.db.one("select 1 from web_grants where revoked_ms is null"))
    throw Error("Unrevoked grant");
  await click("Overview");
  await page.locator(".tiles article").first().waitFor();
  const before = w.inventory().reduce((n, item) => n + item.observed, 0);
  const observed = (n) =>
    page
      .locator(".tiles article")
      .first()
      .getByText(String(n), { exact: true });
  await observed(before).waitFor();
  for (const client of app.io.sockets.sockets.values()) client.conn.close();
  await page.getByText(/Live updates disconnected/).waitFor();
  input.physical[1] = w.stack("minecraft:iron_ingot", 2);
  w.scan(input);
  await page
    .getByText(/Live updates disconnected/)
    .waitFor({ state: "hidden" });
  await observed(before + 2).waitFor();
  if (
    await page
      .locator("body")
      .evaluate((el) => el.scrollWidth > el.clientWidth + 1)
  )
    throw Error("Mobile overview overflow");
  if (errors.length) throw errors[0];
  console.log(
    "PASS Edge order details, trust form, UTC expiry, grant revocation and socket reconnect",
  );
} finally {
  await browser?.close();
  await app.io.close();
  w.db.db.close();
}
