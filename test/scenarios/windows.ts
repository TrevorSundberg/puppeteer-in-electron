import {createWindow, html, scenario, serve} from "../harness.js";
import {app} from "electron";
import assert from "assert";
import pie from "../../bin/index.js";
import puppeteer from "puppeteer-core";

void scenario(async (check) => {
  await pie.initialize(app);
  const browser = await pie.connect(app, puppeteer);

  await check("finds a window that has loaded nothing yet", async () => {
    const window = createWindow();
    const page = await pie.getPage(browser, window);
    assert.strictEqual(page.url(), "about:blank");
    await window.loadURL(html("<title>later</title>"));
    await page.waitForFunction("document.title === 'later'");
  });

  await check("finds a window that has already loaded", async () => {
    const window = createWindow();
    await window.loadURL(html("<title>loaded</title>"));
    const page = await pie.getPage(browser, window);
    assert.strictEqual(await page.title(), "loaded");
  });

  await check("finds the right page for many windows at once", async () => {
    const titles = await Promise.all([..."abcdef"].map(async (name) => {
      const window = createWindow();
      await window.loadURL(html(`<title>${name}</title>`));
      return (await pie.getPage(browser, window)).title();
    }));
    assert.deepStrictEqual(titles, [..."abcdef"]);
  });

  await check("is not blocked by another window that never loaded (#50, #54)", async () => {
    const idle = createWindow();
    const window = createWindow();
    await window.loadURL(html("<title>active</title>"));
    const page = await pie.getPage(browser, window, {timeout: 5000});
    assert.strictEqual(await page.title(), "active");
    assert.strictEqual(idle.webContents.getURL(), "");
  });

  await check("does not interrupt a navigation that is already in flight (#44)", async () => {
    const window = createWindow();
    const load = window.loadURL(html("<title>in flight</title>"));
    const page = await pie.getPage(browser, window);
    await load;
    assert.strictEqual(await page.title(), "in flight");
  });

  await check("never replaces a slow navigation with a blank page", async () => {
    const url = await serve(async () => {
      await new Promise((resolve) => {
        setTimeout(resolve, 800);
      });
      return "<title>slow</title>";
    });
    const window = createWindow();
    const load = window.loadURL(url);
    await assert.rejects(pie.getPage(browser, window, {timeout: 200}), /Timed out after 200ms/u);
    const page = await pie.getPage(browser, window, {timeout: 0});
    await load;
    await page.waitForFunction("document.title === 'slow'");
  });

  await check("does not touch the globals of the page", async () => {
    const window = createWindow();
    await window.loadURL(html("<script>window.puppeteer = 'mine'</script>"));
    const page = await pie.getPage(browser, window);
    assert.strictEqual(await page.evaluate("window.puppeteer"), "mine");
  });

  await check("works whilst DevTools is open and a debugger is attached", async () => {
    const window = createWindow();
    await window.loadURL(html("<title>debugged</title>"));
    window.webContents.openDevTools({mode: "bottom"});
    window.webContents.debugger.attach();
    const page = await pie.getPage(browser, window);
    assert.strictEqual(await page.title(), "debugged");
    assert.ok(window.webContents.debugger.isAttached());
  });

  await check("refuses to navigate when allowBlankNavigate is false", async () => {
    const window = createWindow();
    await assert.rejects(pie.getPage(browser, window, false), /must have loaded a URL/u);
    await assert.rejects(pie.getPage(browser, window, {allowBlankNavigate: false}), /must have loaded a URL/u);
    assert.strictEqual(window.webContents.getURL(), "");
  });

  await check("reports a destroyed window", async () => {
    const window = createWindow();
    const {webContents} = window;
    window.destroy();
    await assert.rejects(pie.getPage(browser, webContents), /destroyed/u);
    await assert.rejects(pie.getPage(browser, window), /destroyed/u);
  });
});
