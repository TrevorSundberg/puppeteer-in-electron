import {app} from "electron";
import {createWindow, html, scenario} from "../harness.js";
import assert from "assert";
import pie from "../../bin/index.js";
import puppeteer from "puppeteer-core";

void scenario(async (check) => {
  app.commandLine.appendSwitch("enable-features", "MyFeature");
  await pie.initialize(app);

  await check("does not override the features that the app enabled", async () => {
    assert.strictEqual(app.commandLine.getSwitchValue("enable-features"), "MyFeature");
  });

  await check("cannot initialize again once ready", async () => {
    await app.whenReady();
    await assert.rejects(pie.initialize(app), /before the electron app is ready/u);
  });

  await check("accepts slowMo and other connect options (#17, #40)", async () => {
    const browser = await pie.connect(app, puppeteer, {defaultViewport: {height: 222, width: 333}, slowMo: 25});
    const page = await pie.getPage(browser, createWindow());
    const start = Date.now();
    await page.goto(html("<title>slow</title>"));
    assert.strictEqual(await page.title(), "slow");
    assert.ok(Date.now() - start >= 25);
    assert.deepStrictEqual(await page.evaluate("[innerWidth, innerHeight]"), [333, 222]);
    await browser.disconnect();
  });

  await check("supports several connections at the same time", async () => {
    const browsers = await Promise.all([pie.connect(app, puppeteer), pie.connect(app, puppeteer)]);
    const window = createWindow();
    await window.loadURL(html("<title>shared</title>"));
    const pages = await Promise.all(browsers.map((browser) => pie.getPage(browser, window)));
    assert.deepStrictEqual(await Promise.all(pages.map((page) => page.title())), ["shared", "shared"]);
    await Promise.all(browsers.map((browser) => browser.disconnect()));
  });

  await check("finds the same window again after losing the connection (#61)", async () => {
    const window = createWindow();
    await window.loadURL(html("<title>reconnected</title>"));
    const first = await pie.connect(app, puppeteer);
    await pie.getPage(first, window);
    await first.disconnect();
    await assert.rejects(pie.getPage(first, window), /disconnected/u);

    const second = await pie.connect(app, puppeteer);
    assert.strictEqual(await (await pie.getPage(second, window)).title(), "reconnected");
  });

  await check("connects promptly long after the app started (#11)", async () => {
    await new Promise((resolve) => {
      setTimeout(resolve, 5000);
    });
    const start = Date.now();
    await pie.connect(app, puppeteer);
    assert.ok(Date.now() - start < 2000);
  });
});
