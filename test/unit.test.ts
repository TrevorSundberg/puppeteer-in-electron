/* Runs in node without electron. Only the DevTools endpoint is real, electron and puppeteer are both faked. */
import {type TestContext, describe, test} from "node:test";
import pie, {connect, getPage, initialize} from "../bin/index.js";
import EventEmitter from "events";
import assert from "assert";
import http from "http";
import type net from "net";
import {setTimeout as sleep} from "timers/promises";

type App = import("electron").App;
type BrowserWindow = import("electron").BrowserWindow;
type WebContents = import("electron").WebContents;

const HOST = "127.0.0.1";
const PORT_SWITCH = "remote-debugging-port";
const wsUrl = (port: string) => `ws://${HOST}:${port}/devtools/browser/fake`;
const TARGET_ID = "TARGET";

/** Many mistakes would only show up as waiting for one of the 30 second timeouts of the library. */
const LIMIT = {timeout: 10000};

const fakeApp = ({ready = false, switches = {}, whenReady = Promise.resolve()}: {
  ready?: boolean;
  switches?: Record<string, string>;
  whenReady?: Promise<void>;
} = {}) => {
  const appended: string[][] = [];
  const values = new Map(Object.entries(switches));
  const app = {
    commandLine: {
      appendSwitch: (name: string, value: string) => {
        appended.push([name, value]);
        values.set(name, value);
      },
      getSwitchValue: (name: string) => values.get(name) ?? ""
    },
    isReady: () => ready,
    whenReady: () => whenReady
  };
  return {app: app as unknown as App, appended};
};

/** Like puppeteer, targets are tested asynchronously and not finding any is a rejection. */
const fakeBrowser = (...targets: any[]) => {
  const notFound = new Error("Timed out after waiting");
  const waits: any[] = [];
  const browser = {
    pages: async () => [] as any[],
    waitForTarget: async (predicate: (target: any) => boolean | Promise<boolean>, options?: {timeout?: number}) => {
      waits.push(options);
      for (const target of targets) {
        if (await predicate(target)) {
          return target;
        }
      }
      throw notFound;
    }
  };
  return {browser, notFound, waits};
};

const fakePuppeteer = () => {
  const {browser} = fakeBrowser();
  const calls: any[] = [];
  const puppeteer = {
    connect: async (options: any) => {
      calls.push(options);
      return browser;
    }
  };
  return {browser, calls, puppeteer};
};

const fakeTarget = (id: string) => {
  const page = {id};
  return {page, target: {_targetId: id, page: async () => page}};
};

/** A target as seen through only the public interface of puppeteer. */
const fakePublicTarget = (id: string, calls: string[]) => {
  const page = {id};
  const target = {
    createCDPSession: async () => ({
      detach: async () => {
        calls.push(`detach ${id}`);
      },
      send: async (command: string) => {
        calls.push(`${command} ${id}`);
        return {targetInfo: {targetId: id}};
      }
    }),
    page: async () => page
  };
  return {page, target};
};

const fakeWindow = ({attached = false, legacy = false, loadError, loading = false, url = "https://example.com/"}: {
  attached?: boolean;
  /** Before electron 41 there was no `getOrCreateDevToolsTargetId`. */
  legacy?: boolean;
  loadError?: Error;
  loading?: boolean;
  url?: string;
} = {}) => {
  const calls: string[] = [];
  const state = {attached, crashed: false, destroyed: false, loading, url};
  const contents = Object.assign(new EventEmitter(), {
    debugger: {
      attach: () => {
        assert.ok(!state.attached, "Debugger is already attached to the target");
        calls.push("attach");
        state.attached = true;
      },
      detach: () => {
        assert.ok(!state.destroyed, "Object has been destroyed");
        calls.push("detach");
        state.attached = false;
      },
      isAttached: () => state.attached,
      sendCommand: async (command: string) => {
        calls.push(command);
        return {targetInfo: {targetId: TARGET_ID}};
      }
    },
    getOrCreateDevToolsTargetId: legacy ? undefined : () => {
      calls.push("getOrCreateDevToolsTargetId");
      return TARGET_ID;
    },
    getURL: () => {
      assert.ok(!state.destroyed, "Object has been destroyed");
      return state.url;
    },
    isDestroyed: () => state.destroyed,
    isCrashed: () => state.crashed,
    isLoadingMainFrame: () => state.loading,
    loadURL: async (to: string) => {
      calls.push(`loadURL ${to}`);
      if (loadError) {
        throw loadError;
      }
      state.url = to;
    },
    setBackgroundThrottling: (allowed: boolean) => {
      calls.push(`setBackgroundThrottling ${allowed}`);
    }
  });
  return {calls, contents, state, window: {webContents: contents} as unknown as BrowserWindow};
};

const serve = async (context: TestContext, handler: http.RequestListener, port = 0): Promise<string> => {
  const server = http.createServer(handler);
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, HOST, resolve);
  });
  context.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return `${(server.address() as net.AddressInfo).port}`;
};

const respond: http.RequestListener = (request, response) => {
  assert.strictEqual(request.url, "/json/version");
  response.end(JSON.stringify({webSocketDebuggerUrl: wsUrl(`${request.socket.localPort}`)}));
};

test("exports the same functions by name and by default", () => {
  assert.deepStrictEqual(pie, {connect, getPage, initialize});
});

describe("initialize", LIMIT, () => {
  test("requires the app", async () => {
    await assert.rejects(pie.initialize(undefined as unknown as App), /'app' was not passed in.*node rather than/u);
  });

  test("must be called before the app is ready", async () => {
    const {app, appended} = fakeApp({ready: true});
    await assert.rejects(pie.initialize(app), /before the electron app is ready/u);
    assert.deepStrictEqual(appended, []);
  });

  for (const port of [-1, 65536, NaN, Infinity, 1.5]) {
    test(`rejects the port ${port}`, async () => {
      const {app, appended} = fakeApp();
      await assert.rejects(pie.initialize(app, port), {message: `Invalid port ${port}.`});
      assert.deepStrictEqual(appended, []);
    });
  }

  for (const port of [1, 9222, 65535]) {
    test(`applies the fixed port ${port} synchronously`, async () => {
      const {app, appended} = fakeApp();
      const promise = pie.initialize(app, port);
      const expected = [[PORT_SWITCH, `${port}`]];
      assert.deepStrictEqual(appended, expected);
      await promise;
      assert.deepStrictEqual(appended, expected);
    });
  }

  for (const args of [[], [0]]) {
    test(`chooses a free port when given (${args})`, async (context) => {
      const {app, appended} = fakeApp();
      await pie.initialize(app, ...args);
      const port = app.commandLine.getSwitchValue(PORT_SWITCH);
      assert.deepStrictEqual(appended, [[PORT_SWITCH, port]]);
      assert.notStrictEqual(port, "0");
      assert.strictEqual(await serve(context, respond, Number(port)), port);
    });
  }

  for (const port of [0, 9222]) {
    test(`leaves the user's enable-features alone with port ${port}`, async () => {
      const {app, appended} = fakeApp({switches: {"enable-features": "Mine"}});
      await pie.initialize(app, port);
      assert.strictEqual(app.commandLine.getSwitchValue("enable-features"), "Mine");
      assert.ok(!appended.flat().includes("enable-features"));
    });

    test(`rejects a second call made at the same time with port ${port}`, async () => {
      const {app, appended} = fakeApp();
      const [first, second] = await Promise.allSettled([pie.initialize(app, port), pie.initialize(app, port)]);
      assert.strictEqual(first.status, "fulfilled");
      assert.strictEqual(second.status, "rejected");
      assert.match(second.reason.message, /Double `initialize`/u);
      assert.strictEqual(appended.length, 1);
    });

    test(`rejects a second call made afterwards with port ${port}`, async () => {
      const {app, appended} = fakeApp();
      await pie.initialize(app, port);
      await assert.rejects(pie.initialize(app, port), /Double `initialize`/u);
      assert.strictEqual(appended.length, 1);
    });
  }

  test("rejects when the user already chose a port on the command line", async () => {
    const {app, appended} = fakeApp({switches: {[PORT_SWITCH]: "9222"}});
    await assert.rejects(pie.initialize(app), /already listening on a port/u);
    assert.deepStrictEqual(appended, []);
  });
});

describe("initialize called from JavaScript", LIMIT, () => {
  test("accepts a port from an environment variable", async () => {
    const {app} = fakeApp();
    await initialize(app, "9222" as any);
    assert.strictEqual(app.commandLine.getSwitchValue(PORT_SWITCH), "9222");
  });
});

describe("connect", LIMIT, () => {
  test("requires puppeteer", async () => {
    const {app} = fakeApp();
    await assert.rejects(pie.connect(app, undefined as any), /'puppeteer' was not passed in/u);
  });

  test("requires initialize", async () => {
    const {calls, puppeteer} = fakePuppeteer();
    await assert.rejects(pie.connect(fakeApp().app, puppeteer), /Was `initialize` called at startup\?/u);
    assert.deepStrictEqual(calls, []);
  });

  test("connects to the endpoint without a viewport", async (context) => {
    const port = await serve(context, respond);
    const {app} = fakeApp({switches: {[PORT_SWITCH]: port}});
    const {browser, calls, puppeteer} = fakePuppeteer();
    assert.strictEqual(await pie.connect(app, puppeteer), browser);
    assert.deepStrictEqual(calls, [{browserWSEndpoint: wsUrl(port), defaultViewport: null}]);
  });

  test("forwards options, but not another endpoint", async (context) => {
    const port = await serve(context, respond);
    const {app} = fakeApp({switches: {[PORT_SWITCH]: port}});
    const {calls, puppeteer} = fakePuppeteer();
    const defaultViewport = {height: 1, width: 2};
    await pie.connect(app, puppeteer, {browserWSEndpoint: "ws://other", defaultViewport, slowMo: 5});
    assert.deepStrictEqual(calls, [{browserWSEndpoint: wsUrl(port), defaultViewport, slowMo: 5}]);
  });

  test("passes on the error of puppeteer", async (context) => {
    const {app} = fakeApp({switches: {[PORT_SWITCH]: await serve(context, respond)}});
    const error = new Error("refused");
    await assert.rejects(pie.connect(app, {connect: () => Promise.reject(error)}), (actual) => actual === error);
  });

  test("waits for an initialize that is still pending", async (context) => {
    const {app} = fakeApp();
    const {browser, puppeteer} = fakePuppeteer();
    const initializing = pie.initialize(app);
    const connecting = pie.connect(app, puppeteer);
    assert.strictEqual(app.commandLine.getSwitchValue(PORT_SWITCH), "");
    await initializing;
    await serve(context, respond, Number(app.commandLine.getSwitchValue(PORT_SWITCH)));
    assert.strictEqual(await connecting, browser);
  });

  test("waits for the app to be ready", async (context) => {
    let requests = 0;
    const port = await serve(context, (request, response) => {
      requests += 1;
      respond(request, response);
    });
    let becomeReady = () => {};
    const whenReady = new Promise<void>((resolve) => {
      becomeReady = resolve;
    });
    const {app} = fakeApp({switches: {[PORT_SWITCH]: port}, whenReady});
    const connecting = pie.connect(app, fakePuppeteer().puppeteer);
    await sleep(100);
    assert.strictEqual(requests, 0);
    becomeReady();
    await connecting;
    assert.strictEqual(requests, 1);
  });

  test("retries until the DevTools server comes up", async (context) => {
    const {app} = fakeApp();
    const {browser, calls, puppeteer} = fakePuppeteer();
    await pie.initialize(app);
    const connecting = pie.connect(app, puppeteer);
    // Long enough for several refused connections.
    await sleep(300);
    assert.deepStrictEqual(calls, []);
    await serve(context, respond, Number(app.commandLine.getSwitchValue(PORT_SWITCH)));
    assert.strictEqual(await connecting, browser);
  });

  const failures: Record<string, (response: http.ServerResponse) => void> = {
    "a dropped connection": (response) => response.destroy(),
    "a connection that switches to another protocol": (response) => {
      response.writeHead(101, {connection: "upgrade", upgrade: "other"});
      response.end();
    },
    "a missing webSocketDebuggerUrl": (response) => response.end("{\"Browser\": \"Chrome\"}"),
    "a truncated body": (response) => {
      response.writeHead(200, {"content-length": 1000});
      response.write("{", () => response.destroy());
    },
    "a webSocketDebuggerUrl that is not a string": (response) => response.end("{\"webSocketDebuggerUrl\": 5}"),
    "a webSocketDebuggerUrl that leads to another host": (response) => {
      response.end(JSON.stringify({webSocketDebuggerUrl: `ws://example.com:${response.socket?.localPort}/`}));
    },
    "a webSocketDebuggerUrl that leads to another port": (response) => {
      response.end(JSON.stringify({webSocketDebuggerUrl: wsUrl("1")}));
    },
    "an empty body": (response) => response.end(),
    "JSON that is not an object": (response) => response.end("null"),
    "malformed JSON": (response) => response.end("<html>")
  };
  for (const [name, fail] of Object.entries(failures)) {
    test(`recovers from ${name}`, async (context) => {
      let requests = 0;
      const port = await serve(context, (request, response) => {
        requests += 1;
        if (requests === 1) {
          fail(response);
        } else {
          respond(request, response);
        }
      });
      const {calls, puppeteer} = fakePuppeteer();
      await pie.connect(fakeApp({switches: {[PORT_SWITCH]: port}}).app, puppeteer);
      assert.strictEqual(requests, 2);
      assert.strictEqual(calls[0].browserWSEndpoint, wsUrl(port));
    });
  }

  test("explains that a port of 0 cannot be connected to", async () => {
    const {app} = fakeApp({switches: {[PORT_SWITCH]: "0"}});
    await assert.rejects(pie.connect(app, fakePuppeteer().puppeteer), /--remote-debugging-port=0/u);
  });

  for (const [name, id, accepted] of [["its own", process.pid, true], ["another", process.pid + 1, false]] as const) {
    test(`${accepted ? "accepts" : "refuses"} a browser that is ${name} process`, async (context) => {
      const {app} = fakeApp({switches: {[PORT_SWITCH]: await serve(context, respond)}});
      const calls: string[] = [];
      const browser = {
        ...fakeBrowser().browser,
        disconnect: async () => {
          calls.push("disconnect browser");
        },
        target: () => ({
          createCDPSession: async () => ({
            detach: async () => {
              calls.push("detach session");
            },
            send: async (command: string) => {
              calls.push(command);
              return {processInfo: [{id: 1, type: "GPU"}, {id, type: "browser"}]};
            }
          })
        })
      };
      const connecting = pie.connect(app, {connect: async () => browser});
      if (accepted) {
        assert.strictEqual(await connecting, browser);
      } else {
        await assert.rejects(connecting, /belongs to another application/u);
      }
      const expected = ["SystemInfo.getProcessInfo", "detach session"];
      assert.deepStrictEqual(calls, accepted ? expected : [...expected, "disconnect browser"]);
    });
  }

  test("gives up after 30 seconds and says why", async (context) => {
    // Only the clock is faked, so that the deadline passes without us waiting for it.
    let now = performance.now();
    context.mock.method(performance, "now", () => now);
    let requests = 0;
    const port = await serve(context, (_request, response) => {
      requests += 1;
      now += requests === 1 ? 29999 : 1;
      response.end("<html>");
    });
    const {calls, puppeteer} = fakePuppeteer();
    await assert.rejects(pie.connect(fakeApp({switches: {[PORT_SWITCH]: port}}).app, puppeteer), (error: Error) => {
      assert.match(error.message, new RegExp(`Unable to reach DevTools on port ${port}`, "u"));
      assert.ok(error.cause instanceof SyntaxError);
      return true;
    });
    assert.strictEqual(requests, 2);
    assert.deepStrictEqual(calls, []);
  });
});

describe("getPage arguments", LIMIT, () => {
  const {page, target} = fakeTarget(TARGET_ID);

  test("requires the browser", async () => {
    await assert.rejects(pie.getPage(undefined as any, fakeWindow().window), /'browser' was not passed in/u);
  });

  test("requires the window", async () => {
    await assert.rejects(pie.getPage(fakeBrowser().browser, undefined as any), /'window' was not passed in/u);
  });

  test("rejects a destroyed window", async () => {
    const {calls, state, window} = fakeWindow();
    state.destroyed = true;
    const {browser} = fakeBrowser(target);
    await assert.rejects(pie.getPage(browser, window), /'window' was already destroyed/u);
    await assert.rejects(pie.getPage(browser, window.webContents), /'window' was already destroyed/u);
    // A closed WebContentsView has no contents at all.
    await assert.rejects(pie.getPage(browser, {webContents: undefined} as any), /'window' was already destroyed/u);
    assert.deepStrictEqual(calls, []);
  });

  test("accepts a WebContents directly", async () => {
    const {browser} = fakeBrowser(target);
    assert.strictEqual(await pie.getPage(browser, fakeWindow().contents as unknown as WebContents), page);
  });

  for (const args of [[], [true], [{}], [{allowBlankNavigate: true}]]) {
    test(`loads about:blank when given (${JSON.stringify(args).slice(1, -1)})`, async () => {
      const {calls, window} = fakeWindow({url: ""});
      assert.strictEqual(await pie.getPage(fakeBrowser(target).browser, window, ...args), page);
      assert.deepStrictEqual(calls, ["loadURL about:blank", "getOrCreateDevToolsTargetId"]);
    });
  }

  for (const options of [false, {allowBlankNavigate: false}]) {
    test(`does not navigate when given ${JSON.stringify(options)}`, async () => {
      const {browser} = fakeBrowser(target);
      const blank = fakeWindow({url: ""});
      await assert.rejects(pie.getPage(browser, blank.window, options), /the window must have loaded a URL/u);
      assert.deepStrictEqual(blank.calls, []);

      const loaded = fakeWindow();
      assert.strictEqual(await pie.getPage(browser, loaded.window, options), page);
      assert.deepStrictEqual(loaded.calls, ["getOrCreateDevToolsTargetId"]);
    });
  }

  for (const backgroundThrottling of [true, false]) {
    test(`sets backgroundThrottling to ${backgroundThrottling}`, async () => {
      const {calls, window} = fakeWindow();
      await pie.getPage(fakeBrowser(target).browser, window, {backgroundThrottling});
      assert.ok(calls.includes(`setBackgroundThrottling ${backgroundThrottling}`));
    });
  }

  test("forwards the timeout", async () => {
    const {browser, waits} = fakeBrowser(target);
    await pie.getPage(browser, fakeWindow().window);
    await pie.getPage(browser, fakeWindow().window, true);
    await pie.getPage(browser, fakeWindow().window, {timeout: 5000});
    // Some of the time may already have been used.
    const expected = [30000, 30000, 5000];
    assert.deepStrictEqual(waits.map(({timeout}, index) => Math.ceil(timeout / 1000) * 1000 === expected[index]),
      [true, true, true]);
  });

  test("forwards timeouts that never expire as 0, which is how puppeteer calls them", async () => {
    const {browser, waits} = fakeBrowser(target);
    for (const timeout of [0, Infinity, 2 ** 31]) {
      await pie.getPage(browser, fakeWindow().window, {timeout});
    }
    assert.deepStrictEqual(waits, [{timeout: 0}, {timeout: 0}, {timeout: 0}]);
  });
});

describe("getPage with a disconnected browser", LIMIT, () => {
  for (const [version, state] of Object.entries({
    current: {connected: false},
    older: {isConnected: () => false}
  })) {
    test(`asks to connect again with ${version} versions of puppeteer`, async () => {
      const {browser} = fakeBrowser(fakeTarget(TARGET_ID).target);
      await assert.rejects(getPage({...browser, ...state}, fakeWindow().window), /disconnected.*`connect`/u);
    });
  }
});

describe("getPage whilst something changes", LIMIT, () => {
  test("rejects when the browser disconnects whilst puppeteer never answers", async () => {
    const state = {connected: true};
    const {browser} = fakeBrowser({_targetId: TARGET_ID, page: () => new Promise(() => {})});
    const finding = getPage(Object.defineProperty({...browser}, "connected", {get: () => state.connected}),
      fakeWindow().window, {timeout: 0});
    setTimeout(() => {
      state.connected = false;
    }, 20);
    await assert.rejects(finding, /disconnected/u);
  });

  test("does not time out because the time of day changed", async (context) => {
    const {page, target} = fakeTarget(TARGET_ID);
    const {state, window} = fakeWindow({loading: true});
    const finding = getPage(fakeBrowser(target).browser, window);
    context.mock.method(Date, "now", () => new Date().getTime() + 3600000);
    await sleep(120);
    state.loading = false;
    assert.strictEqual(await finding, page);
  });
});

describe("getPage called from JavaScript as in v3", LIMIT, () => {
  test("treats null as not allowing a blank navigation", async () => {
    const {window} = fakeWindow({url: ""});
    await assert.rejects(getPage(fakeBrowser().browser, window, null as any), /must have loaded a URL/u);
  });
});

describe("getPage navigation", LIMIT, () => {
  const {page, target} = fakeTarget(TARGET_ID);
  const {browser} = fakeBrowser(target);

  for (const timeout of [30000, 0, Infinity]) {
    test(`waits for a navigation rather than replacing it, with a timeout of ${timeout}`, async () => {
      const {calls, state, window} = fakeWindow({loading: true, url: ""});
      const finding = pie.getPage(browser, window, {allowBlankNavigate: false, timeout});
      await sleep(120);
      assert.deepStrictEqual(calls, []);
      state.url = "https://example.com/";
      state.loading = false;
      assert.strictEqual(await finding, page);
      assert.deepStrictEqual(calls, ["getOrCreateDevToolsTargetId"]);
    });
  }

  test("waits for a page that is known but still loading", async () => {
    const {calls, state, window} = fakeWindow({loading: true});
    const finding = pie.getPage(browser, window);
    await sleep(120);
    assert.deepStrictEqual(calls, []);
    state.loading = false;
    assert.strictEqual(await finding, page);
  });

  test("loads about:blank when the navigation in flight came to nothing", async () => {
    const {calls, state, window} = fakeWindow({loading: true, url: ""});
    const finding = pie.getPage(browser, window);
    await sleep(120);
    state.loading = false;
    assert.strictEqual(await finding, page);
    assert.deepStrictEqual(calls, ["loadURL about:blank", "getOrCreateDevToolsTargetId"]);
  });

  test("rejects rather than cancelling a navigation that outlasts the timeout", async () => {
    const {calls, window} = fakeWindow({loading: true, url: ""});
    await assert.rejects(pie.getPage(browser, window, {timeout: 20}), /after 20ms waiting for the window to finish/u);
    assert.deepStrictEqual(calls, []);
  });

  for (const problem of ["destroyed", "crashed"] as const) {
    test(`rejects when ${problem} during a navigation in flight`, async () => {
      const {calls, state, window} = fakeWindow({loading: true, url: ""});
      const finding = pie.getPage(browser, window);
      state[problem] = true;
      await assert.rejects(finding, new RegExp(`${problem}`, "u"));
      assert.deepStrictEqual(calls, []);
    });

    test(`rejects when ${problem} whilst puppeteer never answers`, async () => {
      for (const never of [
        {...browser, waitForTarget: () => new Promise<any>(() => {})},
        fakeBrowser({_targetId: TARGET_ID, page: () => new Promise(() => {})}).browser
      ]) {
        const {state, window} = fakeWindow();
        const finding = pie.getPage(never, window, {timeout: 0});
        setTimeout(() => {
          state[problem] = true;
        }, 20);
        await assert.rejects(finding, new RegExp(`${problem}`, "u"));
      }
    });
  }

  test("respects the timeout when the page never answers", async () => {
    const {browser: hung} = fakeBrowser({_targetId: TARGET_ID, page: () => new Promise(() => {})});
    await assert.rejects(pie.getPage(hung, fakeWindow().window, {timeout: 20}), /after 20ms waiting for the page/u);
  });

  test("still finds the page when another navigation replaced about:blank", async () => {
    const {window} = fakeWindow({loadError: new Error("ERR_ABORTED"), url: ""});
    assert.strictEqual(await pie.getPage(browser, window), page);
  });
});

describe("getPage targets", LIMIT, () => {
  test("picks the target of the window", async () => {
    const {page, target} = fakeTarget(TARGET_ID);
    const {browser} = fakeBrowser(fakeTarget("OTHER").target, target, fakeTarget("ANOTHER").target);
    assert.strictEqual(await pie.getPage(browser, fakeWindow().window), page);
  });

  test("compares ids synchronously, as puppeteer before 13.4 does not await the result", async () => {
    const {page, target} = fakeTarget(TARGET_ID);
    const targets = [fakeTarget("OTHER").target, target];
    const browser = {
      ...fakeBrowser().browser,
      waitForTarget: async (predicate: (candidate: any) => any) => targets.find(predicate)
    };
    assert.strictEqual(await pie.getPage(browser, fakeWindow().window), page);
  });

  test("reports why no target was found", async () => {
    const {browser, notFound} = fakeBrowser(fakeTarget("OTHER").target);
    await assert.rejects(pie.getPage(browser, fakeWindow().window), (error: Error) => {
      assert.match(error.message, /Unable to find puppeteer Page.*connected to this electron application\?$/u);
      assert.strictEqual(error.cause, notFound);
      return true;
    });
  });

  test("reports a failed about:blank when no target was found", async () => {
    const {browser, notFound} = fakeBrowser();
    const {window} = fakeWindow({loadError: new Error("ERR_FAILED"), url: ""});
    await assert.rejects(pie.getPage(browser, window), (error: Error) => {
      assert.match(error.message, /Unable to find puppeteer Page.*"about:blank" failed: ERR_FAILED$/u);
      assert.strictEqual(error.cause, notFound);
      return true;
    });
  });

  test("asks the debugger for the target id before electron 41", async () => {
    const {page, target} = fakeTarget(TARGET_ID);
    const {calls, window} = fakeWindow({legacy: true});
    assert.strictEqual(await pie.getPage(fakeBrowser(target).browser, window), page);
    assert.deepStrictEqual(calls, ["attach", "Target.getTargetInfo", "detach"]);
  });

  test("does not detach a debugger that the user attached", async () => {
    const {page, target} = fakeTarget(TARGET_ID);
    const {calls, state, window} = fakeWindow({attached: true, legacy: true});
    assert.strictEqual(await pie.getPage(fakeBrowser(target).browser, window), page);
    assert.deepStrictEqual(calls, ["Target.getTargetInfo"]);
    assert.ok(state.attached);
  });

  for (const destroyed of [false, true]) {
    test(`passes on the error of the debugger when destroyed is ${destroyed}`, async () => {
      const {calls, contents, state, window} = fakeWindow({legacy: true});
      const error = new Error("target closed while handling command");
      contents.debugger.sendCommand = async () => {
        state.destroyed = destroyed;
        throw error;
      };
      await assert.rejects(pie.getPage(fakeBrowser().browser, window), (actual) => actual === error);
      assert.deepStrictEqual(calls, destroyed ? ["attach"] : ["attach", "detach"]);
    });
  }

  test("uses a CDP session when targets have no private id", async () => {
    const calls: string[] = [];
    const closed = {createCDPSession: () => Promise.reject(new Error("Target closed"))};
    const {page, target} = fakePublicTarget(TARGET_ID, calls);
    const {browser} = fakeBrowser(closed, fakePublicTarget("OTHER", calls).target, target);
    assert.strictEqual(await pie.getPage(browser, fakeWindow().window), page);
    assert.deepStrictEqual(calls, [
      "Target.getTargetInfo OTHER",
      "detach OTHER",
      `Target.getTargetInfo ${TARGET_ID}`,
      `detach ${TARGET_ID}`
    ]);
  });

  test("forces a page when puppeteer does not treat the target as one", async () => {
    const page = {};
    const target = {_targetId: TARGET_ID, asPage: async () => page, page: async () => null};
    assert.strictEqual(await pie.getPage(fakeBrowser(target).browser, fakeWindow().window), page);
  });
});
