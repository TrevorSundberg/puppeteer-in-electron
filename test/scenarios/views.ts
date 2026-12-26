import {BrowserView, type WebContents, WebContentsView, app} from "electron";
import {createWindow, html, scenario} from "../harness.js";
import assert from "assert";
import path from "path";
import pie from "../../bin/index.js";
import puppeteer from "puppeteer-core";

void scenario(async (check) => {
  await pie.initialize(app);
  const browser = await pie.connect(app, puppeteer);

  await check("finds a WebContentsView in a window that never loaded", async () => {
    const window = createWindow();
    const view = new WebContentsView();
    window.contentView.addChildView(view);
    view.setBounds({height: 300, width: 300, x: 0, y: 0});
    const page = await pie.getPage(browser, view);
    await page.goto(html("<title>view</title>"));
    assert.strictEqual(view.webContents.getTitle(), "view");
  });

  await check("tells a window and its view apart", async () => {
    const window = createWindow();
    const view = new WebContentsView();
    window.contentView.addChildView(view);
    await window.loadURL(html("<title>outer</title>"));
    await view.webContents.loadURL(html("<title>inner</title>"));
    assert.strictEqual(await (await pie.getPage(browser, window)).title(), "outer");
    assert.strictEqual(await (await pie.getPage(browser, view)).title(), "inner");
  });

  await check("finds the deprecated BrowserView", async () => {
    const window = createWindow();
    const view = new BrowserView();
    window.setBrowserView(view);
    const page = await pie.getPage(browser, view);
    await page.goto(html("<title>legacy</title>"));
    assert.strictEqual(view.webContents.getTitle(), "legacy");
  });

  await check("finds a <webview> by its WebContents", async () => {
    const window = createWindow({webPreferences: {webviewTag: true}});
    const attached = new Promise<WebContents>((resolve) => {
      window.webContents.once("did-attach-webview", (_event, contents) => resolve(contents));
    });
    await window.loadURL(html(`<webview src="${html("<title>guest</title>")}"></webview>`));
    const guest = await attached;
    if (guest.isLoading()) {
      await new Promise<void>((resolve) => {
        guest.once("did-stop-loading", () => resolve());
      });
    }
    const page = await pie.getPage(browser, guest);
    assert.strictEqual(await page.title(), "guest");
  });

  await check("runs the preload script of a view (#56)", async () => {
    const window = createWindow();
    const view = new WebContentsView({webPreferences: {preload: path.join(__dirname, "../preload.cjs")}});
    window.contentView.addChildView(view);
    const page = await pie.getPage(browser, view);
    await page.goto(html("<title>preload</title>"));
    assert.strictEqual(await page.evaluate("window.fromPreload"), "preloaded");
  });
});
