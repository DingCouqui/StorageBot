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
  page.on("pageerror", (err) => console.error(err.message));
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
} finally {
  await browser?.close();
  await app.io.close();
  w.db.db.close();
}
