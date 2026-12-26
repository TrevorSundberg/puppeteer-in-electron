import {app} from "electron";
import assert from "assert";
import {fileURLToPath} from "url";
import net from "net";
import path from "path";
import pie from "../../bin/index.js";
import puppeteer from "puppeteer-core";
import {scenario} from "../harness.js";
import {spawn} from "child_process";

const probe = net.createServer().listen(0, "127.0.0.1");
await new Promise((resolve) => {
  probe.once("listening", resolve);
});
const {port} = probe.address() as net.AddressInfo;
await new Promise((resolve) => {
  probe.close(resolve);
});

const args = process.argv.filter((argument) => argument === "--no-sandbox");
const other = spawn(process.execPath, [...args, fileURLToPath(new URL("../port-owner.cjs", import.meta.url))], {
  env: {
    ...process.env,
    PIE_OTHER_PORT: `${port}`,
    PIE_OTHER_USER_DATA: path.join(app.getPath("userData"), "other")
  },
  stdio: "ignore"
});

const isListening = async () => {
  try {
    return (await fetch(`http://127.0.0.1:${port}/json/version`)).ok;
  } catch {
    return false;
  }
};
const deadline = Date.now() + 20000;
while (!await isListening() && Date.now() < deadline) {
  await new Promise((resolve) => {
    setTimeout(resolve, 50);
  });
}

await pie.initialize(app, port);

void scenario(async (check) => {
  await check("refuses to control another application (#9)", async () => {
    await assert.rejects(pie.connect(app, puppeteer), /belongs to another application/u);
  });
  const closed = new Promise((resolve) => {
    other.once("close", resolve);
  });
  other.kill();
  await closed;
});
