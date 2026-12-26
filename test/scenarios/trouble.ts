import {app} from "electron";
import {createWindow, html, scenario, serve} from "../harness.js";
import assert from "assert";
import pie from "../../bin/index.js";
import puppeteer from "puppeteer-core";

const sleep = (ms: number) => new Promise<void>((resolve) => {
  setTimeout(resolve, ms);
});

void scenario(async (check) => {
  await pie.initialize(app);
  const browser = await pie.connect(app, puppeteer);

  await check("waits for a page that is still loading, as v3 did", async () => {
    const url = await serve(async (path) => {
      await sleep(path === "/slow.js" ? 600 : 0);
      return path === "/slow.js" ? "" : "<script src='/slow.js'></script><button>end</button>";
    });
    const window = createWindow();
    const load = window.loadURL(url);
    const page = await pie.getPage(browser, window);
    assert.strictEqual(await page.evaluate("document.readyState + document.querySelector('button').textContent"),
      "completeend");
    await load;
  });

  await check("does not replace a fallback that follows a failed navigation", async () => {
    // Not an unknown scheme, as electron passes those on to the operating system, which then shows a dialog.
    const url = await serve(async (path) => {
      if (path !== "/fallback") {
        return null;
      }
      await sleep(600);
      return "<title>fallback</title>";
    });
    const window = createWindow();
    let failed = false;
    const load = window.loadURL(url).catch(() => {
      failed = true;
      return window.loadURL(`${url}/fallback`);
    });
    const page = await pie.getPage(browser, window);
    await load;
    await page.waitForFunction("document.title === 'fallback'");
    assert.ok(failed);
  });

  await check("allows many calls for one window at once", async () => {
    const window = createWindow();
    const load = window.loadURL(html("<title>popular</title>"));
    const pages = await Promise.all(Array.from({length: 30}, () => pie.getPage(browser, window)));
    await load;
    assert.strictEqual(new Set(pages).size, 1);
  });

  await check("reports a crashed page, and finds it again after reloading", async () => {
    const window = createWindow();
    await window.loadURL(html("<title>phoenix</title>"));
    const gone = new Promise<void>((resolve) => {
      window.webContents.once("render-process-gone", () => resolve());
    });
    window.webContents.forcefullyCrashRenderer();
    await gone;
    await assert.rejects(pie.getPage(browser, window), /has crashed/u);
    window.webContents.reload();
    const page = await pie.getPage(browser, window);
    assert.strictEqual(await page.title(), "phoenix");
  });

  await check("respects the timeout when a page hangs, and recovers by connecting again", async () => {
    const window = createWindow();
    await window.loadURL(html("<title>busy</title>"));
    await window.webContents.executeJavaScript(
      "setTimeout(() => { const end = Date.now() + 6000; while (Date.now() < end); }, 0); 0"
    );
    await sleep(100);
    const start = Date.now();
    await assert.rejects(pie.getPage(browser, window, {timeout: 500}), /Timed out after 500ms/u);
    assert.ok(Date.now() - start < 4000);
    const page = await pie.getPage(await pie.connect(app, puppeteer), window);
    assert.strictEqual(await page.title(), "busy");
  });

  await check("does not wait for a window that is closed in the meantime", async () => {
    const url = await serve(() => sleep(3000).then(() => ""));
    const window = createWindow();
    window.loadURL(url).catch(() => {
      // Closing the window aborts it.
    });
    const finding = pie.getPage(browser, window);
    setTimeout(() => window.destroy(), 200);
    await assert.rejects(finding, /already destroyed/u);
  });
});
