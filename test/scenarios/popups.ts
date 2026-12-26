import {BrowserWindow, app} from "electron";
import {createWindow, scenario, serve} from "../harness.js";
import assert from "assert";
import pie from "../../bin/index.js";
import puppeteer from "puppeteer-core";

void scenario(async (check) => {
  await pie.initialize(app);
  const browser = await pie.connect(app, puppeteer);
  const url = await serve((path) => path === "/popup" ? "<title>popup</title>" :
    "<a href='/popup' target='_blank'>open</a>");

  const open = async () => {
    const window = createWindow();
    await window.loadURL(url);
    window.webContents.setWindowOpenHandler(() => ({
      action: "allow",
      overrideBrowserWindowOptions: {show: false}
    }));
    return {page: await pie.getPage(browser, window, {backgroundThrottling: false}), window};
  };

  await check("emits the puppeteer popup event (#8)", async () => {
    const {page} = await open();
    const [popup] = await Promise.all([
      new Promise<typeof page | null>((resolve) => {
        page.once("popup", resolve);
      }),
      page.click("a")
    ]);
    await popup?.waitForFunction("document.title === 'popup'");
    assert.strictEqual(popup?.url(), `${url}/popup`);
  });

  await check("finds a popup that electron keeps hidden (#8)", async () => {
    const {page, window} = await open();
    const [child] = await Promise.all([
      new Promise<BrowserWindow>((resolve) => {
        window.webContents.once("did-create-window", resolve);
      }),
      page.click("a")
    ]);
    const popup = await pie.getPage(browser, child, {backgroundThrottling: false});
    await popup.waitForFunction("document.title === 'popup'");
    assert.strictEqual(popup.url(), `${url}/popup`);
    assert.strictEqual(child.isVisible(), false);
  });
});
