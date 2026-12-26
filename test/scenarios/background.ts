import {app, nativeImage} from "electron";
import {createUnseenWindow, createWindow, html, scenario} from "../harness.js";
import assert from "assert";
import pie from "../../bin/index.js";
import puppeteer from "puppeteer-core";

const BUTTON = html("<button onclick='document.title = \"clicked\"'>x</button>");

const firstPixel = (image: Electron.NativeImage) => {
  const [blue, green, red] = image.toBitmap();
  return [red, green, blue];
};

void scenario(async (check) => {
  await pie.initialize(app);
  const browser = await pie.connect(app, puppeteer);

  await check("clicks in a minimized window without background throttling (#60)", async () => {
    const window = createUnseenWindow();
    window.minimize();
    await window.loadURL(BUTTON);
    const throttled = await pie.getPage(browser, window);
    await throttled.waitForFunction("document.visibilityState === 'hidden'", {polling: 50});
    const page = await pie.getPage(browser, window, {backgroundThrottling: false});
    await page.waitForSelector("button", {visible: true});
    await page.locator("button").click();
    assert.strictEqual(await page.title(), "clicked");
  });

  await check("clicks in a window that is never shown", async () => {
    const window = createWindow();
    await window.loadURL(BUTTON);
    const page = await pie.getPage(browser, window, {backgroundThrottling: false});
    await page.click("button");
    assert.strictEqual(await page.title(), "clicked");
    assert.strictEqual(window.isVisible(), false);
  });

  await check("leaves throttling alone unless asked", async () => {
    const window = createWindow();
    await pie.getPage(browser, window);
    assert.strictEqual(window.webContents.getBackgroundThrottling(), true);
    await pie.getPage(browser, window, {backgroundThrottling: false});
    assert.strictEqual(window.webContents.getBackgroundThrottling(), false);
  });

  await check("takes screenshots of a window that is never shown, using a frame subscription", async () => {
    const window = createWindow();
    await window.loadURL(html("<body style='background: rgb(255, 0, 0); height: 3000px'></body>"));
    const page = await pie.getPage(browser, window);
    // Chromium only draws a hidden window whilst something subscribes to it, which begins with the first frame.
    await new Promise<unknown>((resolve) => {
      window.webContents.beginFrameSubscription(false, resolve);
    });
    const visible = nativeImage.createFromBuffer(Buffer.from(await page.screenshot()));
    const full = nativeImage.createFromBuffer(Buffer.from(await page.screenshot({fullPage: true})));
    window.webContents.endFrameSubscription();
    assert.deepStrictEqual(firstPixel(visible), [255, 0, 0]);
    assert.deepStrictEqual(firstPixel(full), [255, 0, 0]);
    assert.ok(full.getSize().height >= 3000);
  });

  await check("takes a screenshot of a window that is never shown, using electron", async () => {
    const window = createWindow();
    const page = await pie.getPage(browser, window);
    await page.goto(html("<body style='background: rgb(0, 255, 0)'></body>"));
    assert.deepStrictEqual(firstPixel(await window.webContents.capturePage()), [0, 255, 0]);
  });
});
