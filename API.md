# API

The functions are available both as named exports and on the default export. The signatures below are simplified: the real ones are generic, so that the browser and pages have the types of the puppeteer that you pass in.

- [initialize](#initialize)
- [connect](#connect)
- [getPage](#getpage)
- [GetPageOptions](#getpageoptions)
- [ConnectOptions](#connectoptions)
- [PageSource](#pagesource)

## initialize

```typescript
initialize(app: App, port?: number): Promise<void>
```

Initializes the Electron app to accept puppeteer/DevTools connections. Must be called once, at startup, before the app is ready.

- `app`: the `app` imported from `electron`.
- `port`: the port to host DevTools on. Defaults to `0`, which chooses a free port.

The promise resolves once the port is chosen. You do not have to await it, because `connect` waits for it. It rejects if:

- `app` is missing, which usually means that the script is running in node rather than Electron.
- The app is already ready.
- `port` is not an integer from 0 to 65535.
- The app was already initialized, or was started with `--remote-debugging-port`.

The port only listens on 127.0.0.1 and has no authentication. See [Security](/README.md#security).

## connect

```typescript
connect(app: App, puppeteer: Puppeteer, options?: ConnectOptions): Promise<Browser>
```

Connects puppeteer to the Electron app, and waits for the app to be ready first. Call `initialize` before this. You can connect several times; every connection uses the same port.

- `app`: the `app` imported from `electron`.
- `puppeteer`: the imported puppeteer namespace. Anything with a `connect` function like that of `puppeteer-core` is accepted.
- `options`: see [ConnectOptions](#connectoptions).

Returns the puppeteer `Browser`. It rejects if:

- `initialize` was not called.
- DevTools cannot be reached on the port within about 30 seconds.
- The port belongs to another Electron or Chromium application, whose windows you would otherwise be controlling. This can happen if you choose the port yourself and start the app twice.

## getPage

```typescript
getPage(browser: Browser, window: PageSource, options?: boolean | GetPageOptions): Promise<Page>
```

Finds the puppeteer `Page` of a window or view.

- `browser`: the browser returned by `connect`.
- `window`: see [PageSource](#pagesource).
- `options`: see [GetPageOptions](#getpageoptions). A boolean is the same as passing only `allowBlankNavigate`.

A window can only be found once it has loaded a URL. If it is still loading, `getPage` waits for it to finish. If it has not loaded anything, `getPage` loads `about:blank` first, unless `allowBlankNavigate` is `false`.

It rejects if:

- `browser` is disconnected. Call `connect` again to get a new browser.
- The window was destroyed, or its page crashed. After a crash, reload the window and call `getPage` again.
- The window has no URL and `allowBlankNavigate` is `false`.
- The window is still loading when the timeout runs out. The navigation is left alone.
- The page does not respond before the timeout runs out, for example because its script is stuck in a loop. Puppeteer remembers this failure, so call `connect` again once the page responds.
- The page is not found before the timeout runs out, for example because `browser` is connected to another app.

## GetPageOptions

- `allowBlankNavigate` (`boolean`, default `true`): if no URL is loaded, load `about:blank` so that the page can be found.
- `backgroundThrottling` (`boolean`): Chromium stops rendering windows that are minimized or covered, which makes puppeteer actions such as `page.click` hang. Set this to `false` to keep the page running. If omitted, the window is left as it is. On Electron 41 and older, set it before the window is minimized.
- `timeout` (`number`, default `30000`): how long to wait in milliseconds, which includes waiting for the window to finish loading. `0` waits forever.

## ConnectOptions

The options of `puppeteer.connect`, such as `slowMo` or `protocolTimeout`, except for those that choose what to connect to: `browserURL`, `browserWSEndpoint`, `channel` and `transport`.

`defaultViewport` defaults to `null` here, so that pages keep the size of their window. Puppeteer's own default is 800x600.

The TypeScript type takes the puppeteer namespace as a parameter:

```typescript
import type {ConnectOptions} from "puppeteer-in-electron";
import puppeteer from "puppeteer-core";

const options: ConnectOptions<typeof puppeteer> = {slowMo: 100};
```

## PageSource

What `getPage` can find the page of:

- a `BrowserWindow`
- a `WebContentsView`
- a `BrowserView`, which Electron has deprecated
- a `WebContents`, for example that of a `<webview>`
