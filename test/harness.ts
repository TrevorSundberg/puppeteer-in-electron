/* Runs inside electron. Each scenario is its own process, because an app can only be initialized once. */
import {BrowserWindow, app} from "electron";
import http from "http";

type Check = (name: string, run: () => Promise<void>) => Promise<void>;

const RESULT_PREFIX = "PIE_RESULT ";
// Generous, as merely starting a renderer can take seconds on a busy computer.
const CHECK_TIMEOUT = 40000;

const withTimeout = async <T>(promise: Promise<T>, ms: number): Promise<T> => {
  let timer: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`Timed out after ${ms}ms`)), ms);
      })
    ]);
  } finally {
    clearTimeout(timer);
  }
};

/** The tests must not disturb whoever runs them, so windows are never shown unless a test cannot do without. */
export const createWindow = (options: Electron.BrowserWindowConstructorOptions = {}): BrowserWindow =>
  new BrowserWindow({show: false, ...options});

/**
 * Counts as shown for Chromium, but is transparent, off the screen, and does not take the focus.
 * On CI nobody is disturbed by a normal window, and Linux does not draw one that is off the screen.
 */
export const createUnseenWindow = (): BrowserWindow => {
  const window = createWindow(process.env.CI ? {} :
    {focusable: false, opacity: 0, skipTaskbar: true, x: -10000, y: -10000});
  window.showInactive();
  return window;
};

export const html = (body: string): string => `data:text/html,${encodeURIComponent(body)}`;

/**
 * Serve pages by path from a local server, so that the tests do not depend on the network.
 * Without a page the browser is told that there is no content, which makes the navigation fail.
 */
export const serve = async (handler: (url: string) => string | null | Promise<string | null>): Promise<string> => {
  const server = http.createServer(async (request, response) => {
    const page = await handler(request.url ?? "");
    response.writeHead(page === null ? 204 : 200, {"content-type": "text/html"});
    response.end(page);
  });
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", resolve);
  });
  return `http://127.0.0.1:${(server.address() as {port: number}).port}`;
};

// The runner owns this folder, because it can only be deleted once electron has exited.
if (process.env.PIE_USER_DATA) {
  app.setPath("userData", process.env.PIE_USER_DATA);
}

// Windows that nobody can see would otherwise not be rendered.
app.commandLine.appendSwitch("disable-features", "CalculateNativeWinOcclusion");

app.on("window-all-closed", () => {
  // Stay open between checks.
});

const report = (name: string, error?: unknown) => {
  const message = error instanceof Error ? error.stack ?? error.message : error && String(error);
  console.log(RESULT_PREFIX + JSON.stringify({error: message, name}));
};

// Electron would otherwise show a dialog and wait for somebody to close it.
process.on("uncaughtException", (error) => {
  report("no uncaught exceptions", error);
  app.exit(1);
});
process.on("unhandledRejection", (error) => report("no unhandled rejections", error));

const check: Check = async (name, run) => {
  try {
    await withTimeout(run(), CHECK_TIMEOUT);
    report(name);
  } catch (error) {
    report(name, error);
  }
  for (const window of BrowserWindow.getAllWindows()) {
    window.destroy();
  }
};

export const scenario = async (body: (check: Check) => Promise<void>): Promise<void> => {
  try {
    await body(check);
    report("completed");
  } catch (error) {
    report("completed", error);
  }
  app.exit(0);
};
