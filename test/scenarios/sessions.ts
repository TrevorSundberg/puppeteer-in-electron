import {app, session} from "electron";
import {createWindow, scenario, serve} from "../harness.js";
import assert from "assert";
import pie from "../../bin/index.js";
import puppeteer from "puppeteer-core";

void scenario(async (check) => {
  await pie.initialize(app);
  const browser = await pie.connect(app, puppeteer);

  await check("isolates windows that use an in-memory partition (#53)", async () => {
    const url = await serve(() => "<title>partition</title>");
    const open = async (partition?: string) => {
      const window = createWindow({webPreferences: {partition}});
      const page = await pie.getPage(browser, window);
      await page.goto(url);
      return page;
    };
    const normal = await open();
    await normal.evaluate("document.cookie = 'a=1'; localStorage.setItem('a', '1')");
    const incognito = await open("incognito");
    assert.strictEqual(await normal.evaluate("document.cookie + localStorage.length"), "a=11");
    assert.strictEqual(await incognito.evaluate("document.cookie + localStorage.length"), "0");
    assert.strictEqual(session.fromPartition("incognito").isPersistent(), false);
  });

  await check("sends requests through the proxy of the session (#45)", async () => {
    const proxy = await serve((url) => `<title>proxied ${url}</title>`);
    await session.fromPartition("proxied").setProxy({proxyRules: proxy});
    const window = createWindow({webPreferences: {partition: "proxied"}});
    const page = await pie.getPage(browser, window);
    await page.goto("http://does-not-exist.test/");
    assert.strictEqual(await page.title(), "proxied http://does-not-exist.test/");
  });
});
