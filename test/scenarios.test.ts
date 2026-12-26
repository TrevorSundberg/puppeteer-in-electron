/* Runs in node. Launches every scenario in electron and reports each of its checks as a subtest. */
import assert from "assert";
import electron from "electron";
import fs from "fs";
import os from "os";
import path from "path";
import {spawn} from "child_process";
import {test} from "node:test";

const RESULT_PREFIX = "PIE_RESULT ";
const PROCESS_TIMEOUT = 120000;

interface Result {
  error?: string;
  name: string;
}

const run = (file: string) => new Promise<{output: string; results: Result[]}>((resolve, reject) => {
  // The SUID sandbox is not available to unprivileged users on CI.
  const args = process.platform === "linux" && process.env.CI ? ["--no-sandbox", file] : [file];
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "pie-test-"));
  const child = spawn(electron as unknown as string, args, {
    env: {...process.env, PIE_USER_DATA: userData},
    timeout: PROCESS_TIMEOUT
  });
  let output = "";
  for (const stream of [child.stdout, child.stderr]) {
    stream.setEncoding("utf8");
    stream.on("data", (chunk: string) => {
      output += chunk;
    });
  }
  child.on("error", reject);
  child.on("close", () => {
    fs.rmSync(userData, {force: true, maxRetries: 10, recursive: true, retryDelay: 100});
    resolve({
      output,
      results: output.split(/\r?\n/u).
        filter((line) => line.startsWith(RESULT_PREFIX)).
        map((line) => JSON.parse(line.slice(RESULT_PREFIX.length)))
    });
  });
});

const directory = path.join(__dirname, "scenarios");
const files = fs.readdirSync(directory).filter((file) => /\.m?js$/u.test(file));

test("scenarios", {concurrency: 4}, async (parent) => {
  await Promise.all(files.map((file) => parent.test(path.parse(file).name, async (context) => {
    const {output, results} = await run(path.join(directory, file));
    for (const {error, name} of results) {
      await context.test(name, () => {
        assert.ok(!error, error);
      });
    }
    assert.strictEqual(results.at(-1)?.name, "completed", `The scenario did not complete:\n${output}`);
    assert.doesNotMatch(output, /Warning:/u);
  })));
});
