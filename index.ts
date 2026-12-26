import http from "http";
import net from "net";
import {performance} from "perf_hooks";

type App = import("electron").App;
type WebContents = import("electron").WebContents;

/**
 * Anything that puppeteer can control: a BrowserWindow, a WebContentsView, a BrowserView,
 * or a WebContents directly (for example the contents of a `<webview>`).
 */
export type PageSource = WebContents | {readonly webContents: WebContents};

/**
 * The part of the puppeteer namespace that we use. Declared structurally so that `puppeteer-core`, `puppeteer`,
 * and wrappers such as `puppeteer-extra` are all accepted regardless of their version.
 */
export interface PuppeteerLike {
  connect(options: any): Promise<BrowserLike>;
}

/** The part of the puppeteer Browser that we use. */
export interface BrowserLike {
  /** Older versions of puppeteer have `isConnected` instead. */
  readonly connected?: boolean;
  isConnected?(): boolean;
  pages(...args: any[]): Promise<any[]>;
  waitForTarget(predicate: (target: any) => boolean | Promise<boolean>, options?: {timeout?: number}): Promise<any>;
}

/** The type T, or a fallback for callers who cast to `any`, which used to be needed for the types to match. */
type UnlessAny<T, Fallback, Result> = 0 extends 1 & T ? Fallback : Result;

/** The type of Browser that a given puppeteer namespace connects to. */
export type BrowserOf<P extends PuppeteerLike> =
  UnlessAny<P, import("puppeteer-core").Browser, Awaited<ReturnType<P["connect"]>>>;

/** The type of Page that a given puppeteer Browser contains. */
export type PageOf<B extends BrowserLike> =
  UnlessAny<B, import("puppeteer-core").Page, Awaited<ReturnType<B["pages"]>>[number]>;

/** Options forwarded to `puppeteer.connect`, except for those that choose what to connect to. */
export type ConnectOptions<P extends PuppeteerLike> = Omit<
  NonNullable<Parameters<P["connect"]>[0]>,
  "browserURL" | "browserWSEndpoint" | "channel" | "transport"
>;

export interface GetPageOptions {
  /** If no url is loaded, allow us to load "about:blank" so that we may find the Page. Defaults to true. */
  allowBlankNavigate?: boolean;

  /**
   * Chromium stops rendering windows that are minimized or covered, which makes puppeteer actions such as
   * `page.click` hang. Set this to false to keep the page running. If omitted, the window is left as it is.
   * On electron 41 and older, set it before the window is minimized.
   */
  backgroundThrottling?: boolean;

  /**
   * How long to wait in milliseconds, which includes waiting for the window to finish loading.
   * Defaults to 30000, and 0 waits forever.
   */
  timeout?: number;
}

const HOST = "127.0.0.1";
const PORT_SWITCH = "remote-debugging-port";
const DEFAULT_TIMEOUT = 30000;
const REQUEST_TIMEOUT = 5000;
const RETRY_DELAY = 50;
const MAX_TIMEOUT = 2 ** 31 - 1;

const initializing = new WeakMap<object, Promise<void>>();

/** Unlike the time of day, this does not jump when the clock is changed. */
const now = (): number => performance.now();

const delay = (ms: number): Promise<void> => new Promise((resolve) => {
  setTimeout(resolve, ms);
});

/**
 * Finds a free port on the loopback interface only, so that no firewall prompt is shown.
 * Node binds literal IP addresses before returning to the event loop, meaning that the port
 * is known before electron can become ready even if the caller does not await us.
 */
const findPort = (): Promise<number> => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once("error", reject);
  server.listen(0, HOST, () => {
    const {port} = server.address() as net.AddressInfo;
    server.close();
    resolve(port);
  });
});

const readWebSocketUrl = (port: string): Promise<string> => new Promise((resolve, reject) => {
  const request = http.get({agent: false, host: HOST, path: "/json/version", port}, (response) => {
    let json = "";
    response.setEncoding("utf8");
    response.on("error", reject);
    response.on("data", (chunk: string) => {
      json += chunk;
    });
    response.on("end", () => {
      try {
        const {webSocketDebuggerUrl} = JSON.parse(json);
        const url = new URL(webSocketDebuggerUrl);
        // Whatever answers must not be able to send us elsewhere.
        if (url.hostname !== HOST || (url.port || "80") !== port) {
          throw new Error(`Unexpected 'webSocketDebuggerUrl' ${webSocketDebuggerUrl}.`);
        }
        resolve(webSocketDebuggerUrl);
      } catch (error) {
        reject(error);
      }
    });
  });
  // The `timeout` option of node is only for idle connections, a slow response could still take forever.
  const timer = setTimeout(() => {
    reject(new Error("The request timed out."));
    request.destroy();
  }, REQUEST_TIMEOUT);
  request.on("close", () => {
    clearTimeout(timer);
    // Does nothing if there was a response, but not every way to refuse one is reported as an error.
    reject(new Error("The connection was closed."));
  });
  request.on("error", reject);
});

const waitForWebSocketUrl = async (port: string): Promise<string> => {
  const deadline = now() + DEFAULT_TIMEOUT;
  for (;;) {
    try {
      return await readWebSocketUrl(port);
    } catch (error) {
      if (now() >= deadline) {
        throw new Error(
          `Unable to reach DevTools on port ${port}. The port may be in use by another process.`,
          {cause: error}
        );
      }
    }
    await delay(RETRY_DELAY);
  }
};

/**
 * If another application was already listening on our port then we would be controlling its windows instead.
 */
const isOwnBrowser = async (browser: any): Promise<boolean> => {
  try {
    const session = await browser.target().createCDPSession();
    const {processInfo} = await session.send("SystemInfo.getProcessInfo");
    await session.detach();
    const {id} = processInfo.find(({type}: {type: string}) => type === "browser");
    return id === process.pid;
  } catch {
    // Not being able to tell is no reason to refuse.
    return true;
  }
};

/** Ask electron for the DevTools target id, which is the same id that puppeteer sees. */
const getTargetId = async (contents: WebContents): Promise<string> => {
  // Added in electron 41.
  if (typeof contents.getOrCreateDevToolsTargetId === "function") {
    return contents.getOrCreateDevToolsTargetId();
  }

  const {debugger: session} = contents;
  const wasAttached = session.isAttached();
  if (!wasAttached) {
    session.attach();
  }
  try {
    const {targetInfo} = await session.sendCommand("Target.getTargetInfo");
    return targetInfo.targetId;
  } finally {
    if (!wasAttached && !contents.isDestroyed()) {
      session.detach();
    }
  }
};

const isTargetOfSession = async (target: any, targetId: string): Promise<boolean> => {
  try {
    const session = await target.createCDPSession();
    try {
      const {targetInfo} = await session.send("Target.getTargetInfo");
      return targetInfo.targetId === targetId;
    } finally {
      await session.detach();
    }
  } catch {
    // The target closed while we were looking at it.
    return false;
  }
};

/**
 * The id is not part of the public interface of puppeteer, but it has always existed and saves a round trip per target.
 * It must be compared synchronously, because puppeteer before 13.4 takes any promise to mean that the target matches.
 */
const isTarget = (target: any, targetId: string): boolean | Promise<boolean> =>
  typeof target._targetId === "string" ? target._targetId === targetId : isTargetOfSession(target, targetId);

/**
 * Initialize the electron app to accept puppeteer/DevTools connections.
 * Must be called at startup before the electron app is ready.
 * @param {App} app The app imported from electron.
 * @param {number} port Port to host the DevTools websocket connection. If 0, a free port is chosen.
 * @returns {Promise<void>} Resolves once the port is chosen. {@link connect} waits for this by itself.
 */
export const initialize = async (app: App, port = 0): Promise<void> => {
  if (!app) {
    throw new Error("The parameter 'app' was not passed in. " +
      "This may indicate that you are running in node rather than electron.");
  }

  if (app.isReady()) {
    throw new Error("Must be called at startup before the electron app is ready. " +
      "Call `initialize` at the top level of your main script, before awaiting anything else.");
  }

  // JavaScript callers may pass a string, for example from an environment variable.
  const requestedPort = Number(port);
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new Error(`Invalid port ${port}.`);
  }

  if (initializing.has(app) || app.commandLine.getSwitchValue(PORT_SWITCH)) {
    throw new Error("The electron application is already listening on a port. Double `initialize`?");
  }

  const listen = (actualPort: number) => {
    // Electron only ever listens on the loopback interface.
    app.commandLine.appendSwitch(PORT_SWITCH, `${actualPort}`);
  };

  // Without a port to look for we are done synchronously.
  if (requestedPort !== 0) {
    listen(requestedPort);
    return;
  }

  const promise = findPort().then(listen);
  initializing.set(app, promise);
  try {
    await promise;
  } finally {
    initializing.delete(app);
  }
};

/**
 * Connects puppeteer to the electron app. Must call {@link initialize} before connecting.
 * When connecting multiple times, you use the same port.
 * @param {App} app The app imported from electron.
 * @param {puppeteer} puppeteer The imported puppeteer namespace.
 * @param {ConnectOptions} options Any options of `puppeteer.connect`, such as `slowMo` or `protocolTimeout`.
 * @returns {Promise<Browser>} The puppeteer browser.
 */
export const connect = async <P extends PuppeteerLike>(
  app: App,
  puppeteer: P,
  options?: ConnectOptions<P>
): Promise<BrowserOf<P>> => {
  if (!puppeteer) {
    throw new Error("The parameter 'puppeteer' was not passed in.");
  }

  await initializing.get(app);

  const port = app.commandLine.getSwitchValue(PORT_SWITCH);
  if (!port) {
    throw new Error("The electron application was not setup to listen on a port. Was `initialize` called at startup?");
  }
  if (port === "0") {
    throw new Error("The electron application was started with '--remote-debugging-port=0', so its port is unknown. " +
      "Either remove it and call `initialize`, or choose a port.");
  }

  await app.whenReady();
  const browserWSEndpoint = await waitForWebSocketUrl(port);

  const browser: any = await puppeteer.connect({
    defaultViewport: null,
    ...options,
    browserWSEndpoint
  });
  if (!await isOwnBrowser(browser)) {
    await browser.disconnect();
    throw new Error(`Port ${port} belongs to another application. Choose a different port in \`initialize\`.`);
  }
  return browser;
};

/**
 * Given a BrowserWindow, find the corresponding puppeteer Page.
 * A url/file must be loaded on the window for it to be found. If it is still loading then we wait for it to finish.
 * If no url is loaded, the option 'allowBlankNavigate' allows us to load "about:blank" first.
 * @param {Browser} browser The puppeteer browser instance obtained from calling {@link connect}.
 * @param {PageSource} window The BrowserWindow, WebContentsView, BrowserView, or WebContents
 * for which we want to find the corresponding puppeteer Page.
 * @param {boolean | GetPageOptions} options Either the options, or just the value of 'allowBlankNavigate'.
 * @returns {Promise<Page>} The page that corresponds with the window.
 */
export const getPage = async <B extends BrowserLike>(
  browser: B,
  window: PageSource,
  options: boolean | GetPageOptions = {}
): Promise<PageOf<B>> => {
  if (!browser) {
    throw new Error("The parameter 'browser' was not passed in.");
  }

  if (!window) {
    throw new Error("The parameter 'window' was not passed in.");
  }

  const {
    allowBlankNavigate = true,
    backgroundThrottling,
    timeout = DEFAULT_TIMEOUT
  } = options && typeof options === "object" ? options : {allowBlankNavigate: Boolean(options)};

  const contents = "webContents" in window ? window.webContents : window;
  // Timers fire at once when given more than the maximum, whereas puppeteer takes 0 to mean forever.
  const limit = timeout > 0 && timeout <= MAX_TIMEOUT ? timeout : 0;
  const deadline = limit ? now() + limit : Infinity;
  let waitingFor = "the window to finish loading";

  const throwIfUnusable = () => {
    // A disconnected browser still remembers its pages, but nothing can be done with them.
    if (!(browser.connected ?? browser.isConnected?.() ?? true)) {
      throw new Error("The parameter 'browser' is disconnected. Call `connect` again to get a new browser.");
    }
    if (!contents || contents.isDestroyed()) {
      throw new Error("The parameter 'window' was already destroyed.");
    }
    if (contents.isCrashed()) {
      throw new Error("The page of the parameter 'window' has crashed. Reload it first.");
    }
    if (now() >= deadline) {
      throw new Error(`Timed out after ${timeout}ms waiting for ${waitingFor}.`);
    }
  };

  /** Wait for something that may never happen if the window is closed, crashes, or stops responding. */
  const guard = async <T>(promise: Promise<T>): Promise<T> => {
    let timer: NodeJS.Timeout | undefined;
    const unusable = new Promise<never>((_resolve, reject) => {
      timer = setInterval(() => {
        try {
          throwIfUnusable();
        } catch (error) {
          reject(error);
        }
      }, RETRY_DELAY);
    });
    try {
      const result = await Promise.race([promise, unusable]);
      throwIfUnusable();
      return result;
    } finally {
      clearInterval(timer);
    }
  };

  throwIfUnusable();

  // Whilst loading, the url may not be known yet and the page may still be replaced.
  while (contents.isLoadingMainFrame()) {
    await delay(RETRY_DELAY);
    throwIfUnusable();
  }

  let navigationError = "";
  if (contents.getURL() === "") {
    if (!allowBlankNavigate) {
      throw new Error("In order to get the puppeteer Page, the window must have loaded a URL.");
    }

    waitingFor = "\"about:blank\" to load";
    try {
      await guard(contents.loadURL("about:blank"));
    } catch (error) {
      throwIfUnusable();
      // Another navigation may have replaced ours, in which case the page can still be found.
      navigationError = ` Loading "about:blank" failed: ${error instanceof Error ? error.message : error}`;
    }
  }

  if (backgroundThrottling !== undefined) {
    contents.setBackgroundThrottling(backgroundThrottling);
  }

  const targetId = await getTargetId(contents);

  waitingFor = "puppeteer to find the window";
  let target: any;
  try {
    target = await guard(browser.waitForTarget((test) => isTarget(test, targetId), {
      timeout: limit && Math.max(1, deadline - now())
    }));
  } catch (error) {
    throw new Error(
      `Unable to find puppeteer Page from BrowserWindow. ${error instanceof Error ? error.message : error} ` +
        `Was the browser connected to this electron application?${navigationError}`,
      {cause: error}
    );
  }

  waitingFor = "the page to respond. If it does later, then `connect` again, as puppeteer remembers the failure";
  const page = await guard<any>(target.page()) ?? await guard<any>(target.asPage?.());
  if (!page) {
    throw new Error("Unable to get a puppeteer Page, because puppeteer does not consider this window to be a page.");
  }
  return page;
};

export default {
  connect,
  getPage,
  initialize
};
