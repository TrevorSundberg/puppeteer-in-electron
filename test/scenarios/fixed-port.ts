import {app} from "electron";
import assert from "assert";
import net from "net";
import os from "os";
import pie from "../../bin/index.js";
import puppeteer from "puppeteer-core";
import {createWindow, scenario} from "../harness.js";

const server = net.createServer().listen(0, "127.0.0.1", () => {
  const {port} = server.address() as net.AddressInfo;
  server.close();
  // Not awaited, a fixed port must be applied synchronously.
  void pie.initialize(app, port);
  const applied = app.commandLine.getSwitchValue("remote-debugging-port");

  void scenario(async (check) => {
    await check("listens on the given port", async () => {
      assert.strictEqual(applied, `${port}`);
      const browser = await pie.connect(app, puppeteer);
      assert.strictEqual(new URL(browser.wsEndpoint()).host, `127.0.0.1:${port}`);
      assert.strictEqual((await pie.getPage(browser, createWindow())).url(), "about:blank");
    });

    await check("cannot be reached from the network", async () => {
      const canConnect = (host: string) => new Promise<boolean>((resolve) => {
        const socket = net.connect({host, port, timeout: 2000});
        const finish = (connected: boolean) => {
          socket.destroy();
          resolve(connected);
        };
        socket.once("connect", () => finish(true));
        socket.once("error", () => finish(false));
        socket.once("timeout", () => finish(false));
      });
      assert.ok(await canConnect("127.0.0.1"));
      const external = Object.values(os.networkInterfaces()).flat().
        filter((address) => address?.family === "IPv4" && !address.internal);
      const reachable = await Promise.all(external.map((address) => canConnect(address?.address ?? "")));
      assert.ok(!reachable.includes(true));
    });
  });
});
