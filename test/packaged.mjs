/* Runs in node. Installs the built library into a tiny app as a user would, packages the app, and launches it. */
import {execSync, spawn} from "node:child_process";
import checksums from "electron/checksums.json" with {type: "json"};
import electron from "electron/package.json" with {type: "json"};
import fs from "node:fs";
import os from "node:os";
import {packager} from "@electron/packager";
import path from "node:path";
import puppeteer from "puppeteer-core/package.json" with {type: "json"};
import {setTimeout as delay} from "node:timers/promises";

const NAME = "pie-packaged";
const SUCCESS = "PIE_PACKAGED_OK";
const PROCESS_TIMEOUT = 30000;
const REMOVE_ATTEMPTS = 20;
const REMOVE_DELAY = 250;

const MAIN = `
const {BrowserWindow, app} = require("electron");
const {inspect} = require("util");

const finish = (message, code) => process.stdout.write(message + "\\n", () => app.exit(code));

// Otherwise electron shows the error in a dialog, which waits for a click.
const fail = (error) => finish(inspect(error), 1);
process.on("uncaughtException", fail);
process.on("unhandledRejection", fail);

app.setPath("userData", process.env.PIE_USER_DATA);

const pie = require("puppeteer-in-electron");
const puppeteer = require("puppeteer-core");

const main = async () => {
  if (!app.isPackaged || !__dirname.endsWith("app.asar")) {
    throw new Error("Expected to run from the archive of a packaged app, not from " + __dirname);
  }
  await pie.initialize(app);
  const browser = await pie.connect(app, puppeteer);
  const window = new BrowserWindow({show: false});
  await window.loadFile("index.html");
  const page = await pie.getPage(browser, window);
  const title = await page.title();
  if (title !== "packaged") {
    throw new Error("Found the wrong page: " + title);
  }
  finish("${SUCCESS}", 0);
};

main();
`;

const createApp = (directory) => {
  fs.mkdirSync(directory);
  fs.writeFileSync(path.join(directory, "main.js"), MAIN);
  fs.writeFileSync(path.join(directory, "index.html"), "<title>packaged</title>");
  fs.writeFileSync(path.join(directory, "package.json"), JSON.stringify({
    dependencies: {
      "puppeteer-core": puppeteer.version,
      "puppeteer-in-electron": `file:${path.join(import.meta.dirname, "..")}`
    },
    main: "main.js",
    name: NAME,
    version: "1.0.0"
  }));

  // Copies only the files that we would publish, rather than linking to the repository.
  execSync("npm install --install-links --ignore-scripts --prefer-offline --no-audit --no-fund", {
    cwd: directory,
    stdio: "pipe"
  });
};

const run = (executable, userData) => new Promise((resolve, reject) => {
  // The SUID sandbox is not available to unprivileged users on CI.
  const args = process.platform === "linux" && process.env.CI ? ["--no-sandbox"] : [];
  const child = spawn(executable, args, {
    env: {...process.env, PIE_USER_DATA: userData},
    killSignal: "SIGKILL",
    timeout: PROCESS_TIMEOUT
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk) => {
      output += chunk;
    });
  }
  child.on("error", reject);
  child.on("close", (code, signal) => {
    if (code === 0 && output.includes(SUCCESS)) {
      resolve();
    } else {
      reject(new Error(`The packaged app failed with ${signal ?? `code ${code}`}:\n${output}`));
    }
  });
});

/**
 * Windows keeps files locked for a moment after the app has closed. The `maxRetries` option of node is no help,
 * as `rmSync` may ignore it, and `rm` applies it to every level of directories which can take forever.
 */
const remove = async (directory) => {
  for (let attempt = 1; ; attempt += 1) {
    try {
      fs.rmSync(directory, {force: true, recursive: true});
      return;
    } catch (error) {
      if (attempt === REMOVE_ATTEMPTS) {
        // Not thrown, as that would hide why the test failed.
        console.warn(`Unable to delete the temporary directory: ${error.message}`);
        return;
      }
    }
    await delay(REMOVE_DELAY);
  }
};

// On Windows the temporary directory may be given by its short name, such as "RUNNER~1".
const temporary = fs.mkdtempSync(path.join(fs.realpathSync.native(os.tmpdir()), `${NAME}-`));
try {
  const app = path.join(temporary, "app");
  createApp(app);

  const [packaged] = await packager({
    asar: true,
    dir: app,
    // Otherwise the checksums are downloaded every time, even when electron itself is cached.
    download: {checksums},
    electronVersion: electron.version,
    name: NAME,
    out: path.join(temporary, "out"),
    quiet: true,
    // The default is shared with, and emptied by, every other packager on this computer.
    tmpdir: temporary
  });

  const executables = {darwin: `${NAME}.app/Contents/MacOS/${NAME}`, win32: `${NAME}.exe`};
  const userData = path.join(temporary, "user-data");
  fs.mkdirSync(userData);
  await run(path.join(packaged, executables[process.platform] ?? NAME), userData);
  console.log("The packaged app found the page of its window.");
} finally {
  await remove(temporary);
}
