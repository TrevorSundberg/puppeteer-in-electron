/* Never runs. Compiling this file checks the types that users see with the real electron and puppeteer. */
import type {App, BrowserView, BrowserWindow, WebContents, WebContentsView} from "electron";
import pie, {connect, getPage, initialize} from "../bin/index.js";
import puppeteer, {type Browser, type Page} from "puppeteer-core";
import type {ConnectOptions} from "../bin/index.js";

/** Only true for identical types. Unlike a check for assignability, `any` is not equal to anything else. */
type Equal<A, B> = (<T>() => T extends A ? 1 : 2) extends <T>() => T extends B ? 1 : 2 ? true : false;

declare const assertType: <T extends true>() => T;

declare const app: App;
declare const window: BrowserWindow;
declare const browserView: BrowserView;
declare const webContentsView: WebContentsView;
declare const webContents: WebContents;

export const equalRejectsAny = () => {
  assertType<Equal<Browser, Browser>>();
  assertType<Equal<Equal<any, Browser>, false>>();
  assertType<Equal<Equal<Page, any>, false>>();
  assertType<Equal<Equal<Page | null, Page>, false>>();
  // @ts-expect-error The assertion itself must fail for types that differ.
  assertType<Equal<any, Browser>>();
};

export const returnsPuppeteerTypes = async () => {
  const browser = await pie.connect(app, puppeteer);
  assertType<Equal<typeof browser, Browser>>();
  const page = await pie.getPage(browser, window);
  assertType<Equal<typeof page, Page>>();
  // @ts-expect-error Would be allowed if the page were `any`.
  page.notAMethod();
};

/** Casting was the workaround for the types of v3 not matching (#59), and still gave callers the right types. */
export const returnsPuppeteerTypesWhenCast = async () => {
  const browser = await pie.connect(app, puppeteer as any);
  assertType<Equal<typeof browser, Browser>>();
  const page = await pie.getPage(browser as any, window);
  assertType<Equal<typeof page, Page>>();
  return page;
};

export const acceptsEveryPageSource = async (browser: Browser) => {
  const pages = await Promise.all([
    pie.getPage(browser, window),
    pie.getPage(browser, browserView),
    pie.getPage(browser, webContentsView),
    pie.getPage(browser, webContents)
  ]);
  assertType<Equal<typeof pages, [Page, Page, Page, Page]>>();
  // @ts-expect-error Not something that has a page.
  await pie.getPage(browser, app);
  // @ts-expect-error The window is required.
  await pie.getPage(browser);
  return pages;
};

export const connectOptions = async () => {
  const browser = await pie.connect(app, puppeteer, {
    acceptInsecureCerts: true,
    defaultViewport: {height: 600, width: 800},
    protocolTimeout: 1000,
    slowMo: 10,
    targetFilter: (target) => target.type() === "page"
  });
  assertType<Equal<typeof browser, Browser>>();
  await pie.connect(app, puppeteer, {});
  await pie.connect(app, puppeteer, {defaultViewport: null});
  const options: ConnectOptions<typeof puppeteer> = {slowMo: 10};
  await pie.connect(app, puppeteer, options);

  // @ts-expect-error We choose what to connect to.
  await pie.connect(app, puppeteer, {browserWSEndpoint: "ws://127.0.0.1"});
  // @ts-expect-error We choose what to connect to.
  await pie.connect(app, puppeteer, {browserURL: "http://127.0.0.1"});
  // @ts-expect-error We choose what to connect to.
  await pie.connect(app, puppeteer, {channel: "chrome"});
  // @ts-expect-error Not an option of puppeteer.
  await pie.connect(app, puppeteer, {notAnOption: true});
  // @ts-expect-error The value has the wrong type.
  await pie.connect(app, puppeteer, {slowMo: "10"});
  return browser;
};

export const pageOptions = async (browser: Browser) => {
  await pie.getPage(browser, window, {});
  await pie.getPage(browser, window, {allowBlankNavigate: false, backgroundThrottling: false, timeout: 1000});
  // @ts-expect-error Not an option.
  await pie.getPage(browser, window, {notAnOption: true});
  // @ts-expect-error The value has the wrong type.
  await pie.getPage(browser, window, {timeout: "1000"});
};

/** Code written for v3, where every type was named explicitly and options did not exist. */
export const compilesAsV3 = async (namespace: typeof import("puppeteer-core"), allowBlankNavigate: boolean) => {
  const initialized: Promise<void> = pie.initialize(app);
  await initialized;
  await pie.initialize(app, 9222);
  const browser: Browser = await pie.connect(app, puppeteer);
  const page: Page = await pie.getPage(browser, window, false);
  const viewPage: Page = await pie.getPage(browser, browserView, true);
  assertType<Equal<Awaited<ReturnType<typeof getPage<Browser>>>, Page>>();
  await pie.getPage(browser, window, allowBlankNavigate);

  // The parameter used to be typed as the whole module rather than its default export.
  const fromNamespace = await connect(app, namespace);
  assertType<Equal<typeof fromNamespace, Browser>>();
  await initialize(app);
  return [page, viewPage, await getPage(fromNamespace, window)];
};
