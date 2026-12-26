import {app} from "electron";
import {connect, getPage, initialize} from "../../bin/index.js";
import {createWindow, html, scenario} from "../harness.js";
import assert from "assert";
import pie from "../../bin/index.js";
import puppeteer from "puppeteer-core";

await initialize(app);

void scenario(async (check) => {
  await check("works from an ES module with named imports", async () => {
    const browser = await connect(app, puppeteer);
    const page = await getPage(browser, createWindow());
    await page.goto(html("<title>esm</title>"));
    assert.strictEqual(await page.title(), "esm");
  });

  await check("has the same functions on the default import", async () => {
    assert.strictEqual(pie.connect, connect);
    assert.strictEqual(pie.getPage, getPage);
    assert.strictEqual(pie.initialize, initialize);
  });
});
