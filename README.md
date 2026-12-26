# Introducing puppeteer-in-electron
Use puppeteer to test and control your electron application.
```
npm install puppeteer-in-electron puppeteer-core electron
```

See the [API documentation](/API.md).

# When to use this
Use this library when your Electron app automates its own windows from inside its main process, for example to load a site in a `BrowserWindow` and click through it.

To test an app from the outside, end to end, use [Playwright's Electron support](https://playwright.dev/docs/api/class-electron) instead. It launches the app for you and works with its windows from your test runner. Playwright describes this support as experimental.

# Supported versions
- Electron 28 or newer. Tested on 28, 30, 34, 37, 40, 41, 44, 45 and the beta of 46.
- puppeteer-core 13.4 or newer. Tested up to 26.

puppeteer-core 25 and newer is an ES module. Loading it with `require` needs a recent Electron 34 or newer, before that use `await import("puppeteer-core")`.

# JavaScript
```javascript
const {BrowserWindow, app} = require("electron");
const pie = require("puppeteer-in-electron")
const puppeteer = require("puppeteer-core");

const main = async () => {
  await pie.initialize(app);
  const browser = await pie.connect(app, puppeteer);
 
  const window = new BrowserWindow();
  const url = "https://example.com/";
  await window.loadURL(url);
 
  const page = await pie.getPage(browser, window);
  console.log(page.url());
  window.destroy();
};

main();
```

# TypeScript
```typescript
import {BrowserWindow, app} from "electron";
import pie from "puppeteer-in-electron";
import puppeteer from "puppeteer-core";

const main = async () => {
  await pie.initialize(app);
  const browser = await pie.connect(app, puppeteer);

  const window = new BrowserWindow();
  const url = "https://example.com/";
  await window.loadURL(url);

  const page = await pie.getPage(browser, window);
  console.log(page.url());
  window.destroy();
};

main();
```

# Recipes
These continue from the examples above: `browser` is the connected browser and `url` is the page to load.

## Views and `<webview>`
`getPage` also accepts a `WebContentsView`.

```javascript
const window = new BrowserWindow();
const view = new WebContentsView();
window.contentView.addChildView(view);
view.setBounds({x: 0, y: 0, width: 800, height: 600});

const page = await pie.getPage(browser, view);
await page.goto(url);
```

For a `<webview>`, pass its `WebContents` once it has loaded.

```javascript
const window = new BrowserWindow({webPreferences: {webviewTag: true}});
const attached = new Promise((resolve) => {
  window.webContents.once("did-attach-webview", (event, contents) => resolve(contents));
});
await window.loadURL(url);

const guest = await attached;
if (guest.isLoading()) {
  await new Promise((resolve) => guest.once("did-stop-loading", resolve));
}
const page = await pie.getPage(browser, guest);
```

## Preload scripts
Set `preload` in the `webPreferences` of the view that loads the page. A view does not use the `webPreferences` of its parent window.

```javascript
const view = new WebContentsView({
  webPreferences: {preload: path.join(__dirname, "preload.js")}
});
```

## Minimized, covered and hidden windows
Chromium stops rendering windows that are minimized or covered, which makes actions such as `page.click` hang. Turn background throttling off to keep the page running. This also works for windows created with `show: false`.

On Electron 41 and older this does not wake up a window that is already minimized, so call `getPage` with this option before you minimize it.

```javascript
const page = await pie.getPage(browser, window, {backgroundThrottling: false});
```

## Screenshots of windows that are never shown
`page.screenshot` hangs in a window that has never been shown, even with background throttling off. If the visible area is enough, use Electron's own `capturePage`. Call it after `getPage`: straight after `loadURL` there may be nothing to capture yet, and it rejects with `UnknownVizError`.

```javascript
const image = await window.webContents.capturePage();
fs.writeFileSync("screenshot.png", image.toPNG());
```

To use the options of puppeteer, such as `fullPage` or `clip`, subscribe to the frames of the window, which makes Chromium draw it. Wait for the first frame before you take the screenshot, otherwise it still hangs now and then.

```javascript
await new Promise((resolve) => window.webContents.beginFrameSubscription(false, resolve));
try {
  await page.screenshot({path: "screenshot.png", fullPage: true});
} finally {
  window.webContents.endFrameSubscription();
}
```

## Incognito
Use a partition whose name does not start with `persist:`. Its cookies and storage are kept in memory and are separate from those of other windows. Windows that use the same name share them.

```javascript
const window = new BrowserWindow({webPreferences: {partition: "incognito"}});
```

## Proxies
Set the proxy on the Electron session that the window uses.

```javascript
await session.fromPartition("proxied").setProxy({proxyRules: "http://127.0.0.1:8080"});
const window = new BrowserWindow({webPreferences: {partition: "proxied"}});
```

## Popups
Listen to the `popup` event of the page before the click that opens the popup.

```javascript
const [popup] = await Promise.all([
  new Promise((resolve) => page.once("popup", resolve)),
  page.click("a[target=_blank]")
]);
```

To keep popups hidden, set `show: false` in the window open handler. Electron passes the new window to `did-create-window`, and `getPage` finds its page.

```javascript
window.webContents.setWindowOpenHandler(() => ({
  action: "allow",
  overrideBrowserWindowOptions: {show: false}
}));
const [child] = await Promise.all([
  new Promise((resolve) => window.webContents.once("did-create-window", resolve)),
  page.click("a[target=_blank]")
]);
const popup = await pie.getPage(browser, child, {backgroundThrottling: false});
```

## Connect options
The third parameter of `connect` takes the options of `puppeteer.connect`, such as `slowMo`.

```javascript
const browser = await pie.connect(app, puppeteer, {slowMo: 100});
```

## puppeteer-extra
Wrap `puppeteer-core` with `addExtra` and pass the result to `connect`.

```javascript
const {addExtra} = require("puppeteer-extra");

const puppeteer = addExtra(require("puppeteer-core"));
puppeteer.use(plugin);
const browser = await pie.connect(app, puppeteer);
```

## Reconnecting
Puppeteer does not reconnect by itself. When the browser emits `disconnected`, its pages stop working: call `connect` and `getPage` again. The window keeps its contents. This has not been tested with a real system suspend.

```javascript
let browser;
let page;
const attach = async () => {
  browser = await pie.connect(app, puppeteer);
  browser.once("disconnected", attach);
  page = await pie.getPage(browser, window);
};
await attach();
```

The event is also emitted when you call `browser.disconnect()` yourself.

# Troubleshooting
**Must be called at startup before the electron app is ready**

Electron only opens the DevTools port while it starts. Call `pie.initialize(app)` at the top level of your main script, before awaiting anything else, and not inside `app.whenReady()` or a `ready` handler. `connect` and `getPage` can be called at any time after that.

**The parameter 'app' was not passed in**

The script is running in node, where `require("electron")` does not provide `app`. Run it with Electron: `npx electron main.js` rather than `node main.js`.

# Security
`initialize` opens a DevTools port that stays open for as long as the app runs. It only listens on 127.0.0.1, so other machines cannot reach it, but it has no authentication. Any program running on the same machine can connect to it and control the app: read its pages, cookies and storage, and run scripts in its windows. Do not call `initialize` in an app, or a build of it, where that is not acceptable.
