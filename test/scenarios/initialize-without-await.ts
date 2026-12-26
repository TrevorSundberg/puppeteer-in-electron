/* In v2 `initialize` was called without awaiting it, which must keep working even if startup is slow (#41). */
import {app} from "electron";
import {createWindow, html, scenario} from "../harness.js";
import assert from "assert";
import pie from "../../bin/index.js";
import puppeteer from "puppeteer-core";

void pie.initialize(app);
const second = assert.rejects(pie.initialize(app), /Double `initialize`/u);
const connecting = pie.connect(app, puppeteer);

const end = Date.now() + 1000;
while (Date.now() < end) {
  // Block, so that electron has as much as possible to catch up on by the time that we return.
}

void scenario(async (check) => {
  await check("connects without awaiting initialize", async () => {
    const page = await pie.getPage(await connecting, createWindow());
    await page.goto(html("<title>v2</title>"));
    assert.strictEqual(await page.title(), "v2");
  });

  await check("rejects a second initialize", () => second);
});
