import { once } from "node:events";
import { chromium, type Browser } from "playwright-core";
import { App } from "../src/api.js";
import { check } from "../src/config.js";
import type { World } from "../src/world.js";

// Use the actual completed survey, with no admin token or action scheduler.
export async function checkPaperWeb(w: World) {
  check(w.c.mode === "observe" && !w.safety.armed, "NOT_OBSERVING");
  const totals = new Map<string, number>();
  for (const box of w.boxes) {
    check(w.fresh(box), "STALE_SURVEY");
    for (const item of box.physical) {
      if (item && item.effectivePolicy !== "IGNORE")
        totals.set(
          item.variantId,
          (totals.get(item.variantId) ?? 0) + item.count,
        );
    }
  }
  const app = new App(w);
  let browser: Browser | undefined;
  try {
    app.server.listen(0, "127.0.0.1");
    await once(app.server, "listening");
    const address = app.server.address();
    check(address && typeof address !== "string");
    app.env.STORAGEBOT_WEB_PORT = String(address.port);
    const url = "http://127.0.0.1:" + address.port;
    browser = await chromium.launch({
      channel: "msedge",
      headless: true,
      args: ["--disable-background-networking"],
    });
    const page = await browser.newPage({ locale: "en-US" });
    page.setDefaultTimeout(6000);
    let failed = false;
    page.on("pageerror", () => {
      failed = true;
    });
    await page.route("**/*", (route) =>
      new URL(route.request().url()).origin === url
        ? route.continue()
        : route.abort(),
    );
    await page.goto(url);
    await page.locator(".map button").last().waitFor();
    check(
      (await page.locator(".map button").count()) === w.boxes.length,
      "WEB_COVERAGE",
    );
    const observed = [...totals.values()].reduce((n, x) => n + x, 0);
    for (const locale of ["en-US", "zh-CN"]) {
      await page.locator("header select").selectOption(locale);
      await page
        .locator(".tiles article")
        .first()
        .getByText(new Intl.NumberFormat(locale).format(observed), {
          exact: true,
        })
        .waitFor();
    }
    const response = page.waitForResponse((r) =>
      r.url().startsWith(url + "/api/v1/inventory?"),
    );
    await page.getByRole("button", { name: "库存", exact: true }).click();
    const result = await (await response).json();
    check(result.total === totals.size, "WEB_VARIANTS");
    for (const x of result.data)
      check(x.observed === totals.get(x.variantId), "WEB_COUNT");
    check(!failed && !w.safety.armed && w.safety.connected, "WEB_STATE");
    console.log(
      "PASS Paper observe, bilingual overview and inventory",
      result.data.length,
      "of",
      result.total,
      "variants",
    );
  } finally {
    await browser?.close();
    await app.io.close();
  }
}
