import {app} from "electron";
import {createUnseenWindow, createWindow, html, scenario} from "../harness.js";
import assert from "assert";
import pie from "../../bin/index.js";
import puppeteer from "puppeteer-core";

void scenario(async (check) => {
  await pie.initialize(app);
  const browser = await pie.connect(app, puppeteer);
  const open = () => pie.getPage(browser, createWindow(), {backgroundThrottling: false});

  await check("intercepts requests", async () => {
    const page = await open();
    await page.setRequestInterception(true);
    page.on("request", (request) => {
      void request.respond({body: `<title>mocked ${request.url()}</title>`, contentType: "text/html"});
    });
    await page.goto("https://does-not-exist.test/");
    assert.strictEqual(await page.title(), "mocked https://does-not-exist.test/");
  });

  await check("types, selects and uses locators", async () => {
    const page = await open();
    await page.goto(html("<input id='text'><select><option>a<option>b</select>"));
    await page.locator("#text").fill("hello");
    await page.select("select", "b");
    assert.strictEqual(await page.evaluate("document.querySelector('#text').value"), "hello");
    assert.strictEqual(await page.evaluate("document.querySelector('select').value"), "b");
  });

  await check("uploads a file", async () => {
    const page = await open();
    await page.goto(html("<input type='file'>"));
    const input = await page.waitForSelector("input[type=file]");
    await (input as import("puppeteer-core").ElementHandle<HTMLInputElement>).uploadFile(__filename);
    assert.strictEqual(await page.evaluate("document.querySelector('input').files[0].name"), "features.js");
  });

  await check("exposes functions of the main process to the page", async () => {
    const page = await open();
    await page.exposeFunction("add", (a: number, b: number) => a + b);
    await page.goto(html("<title>expose</title>"));
    assert.strictEqual(await page.evaluate("window.add(2, 3)"), 5);
  });

  await check("takes a screenshot", async () => {
    const page = await pie.getPage(browser, createUnseenWindow(), {backgroundThrottling: false});
    await page.goto(html("<h1>hello</h1>"));
    assert.deepStrictEqual([...(await page.screenshot()).subarray(1, 4)], [..."PNG"].map((c) => c.charCodeAt(0)));
  });
});
