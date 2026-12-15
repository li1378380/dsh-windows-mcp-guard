import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  appendLog,
  detectStartCommand,
  launchDetached,
  probeHttp,
  quoteIfNeeded,
  readTail,
  MAX_LOG_BYTES,
} from "../lib/core.mjs";

let passed = 0;
function ok(name) {
  passed += 1;
  console.log(`ok   ${name}`);
}

// --- quoteIfNeeded ---
assert.equal(quoteIfNeeded("C:\\Tools\\a.exe"), "C:\\Tools\\a.exe");
assert.equal(quoteIfNeeded("C:\\My Tools\\a.exe"), '"C:\\My Tools\\a.exe"');
assert.equal(quoteIfNeeded('"already quoted"'), '"already quoted"');
ok("quoteIfNeeded");

// --- probeHttp (mcp-like, foreign http, timeout, dead) ---
const server = createServer((req, res) => {
  if (req.url === "/plain") {
    res.writeHead(200, { "content-type": "text/plain" });
    res.end("ok");
    return;
  }
  if (req.url === "/slow") return; // never answers -> timeout
  res.writeHead(400, { "content-type": "application/json", "mcp-session-id": "test-session" });
  res.end('{"jsonrpc":"2.0","id":null,"error":{"code":-32600,"message":"Bad Request: Missing session ID"}}');
});
await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const { port } = server.address();
const alive = await probeHttp(`http://127.0.0.1:${port}/mcp`, 2000);
assert.equal(alive.alive, true);
assert.equal(alive.status, 400);
assert.equal(alive.mcpLike, true);
ok("probeHttp mcp-like alive");

const plain = await probeHttp(`http://127.0.0.1:${port}/plain`, 2000);
assert.equal(plain.alive, true);
assert.equal(plain.mcpLike, false);
ok("probeHttp foreign http is not mcp-like");

const slow = await probeHttp(`http://127.0.0.1:${port}/slow`, 800);
assert.equal(slow.alive, false);
assert.equal(slow.timedOut, true);
ok("probeHttp timeout flagged");

await new Promise((resolve) => { server.close(resolve); server.closeAllConnections?.(); });
const dead = await probeHttp(`http://127.0.0.1:${port}/mcp`, 1500);
assert.equal(dead.alive, false);
assert.equal(dead.timedOut, false);
assert.ok(dead.error);
ok("probeHttp dead");

// --- detectStartCommand ---
const root = mkdtempSync(join(tmpdir(), "guard-test-"));
try {
  const home = join(root, "home");
  const appData = join(root, "appdata");
  const startup = join(appData, "Microsoft", "Windows", "Start Menu", "Programs", "Startup");
  mkdirSync(home, { recursive: true });
  mkdirSync(startup, { recursive: true });
  const env = { USERPROFILE: home, HOME: home, APPDATA: appData };

  // nothing anywhere -> null
  assert.equal(detectStartCommand({ env, resolveLnk: () => null }), null);
  ok("detect: nothing -> null");

  // startup folder direct script
  const cmdPath = join(startup, "Windows-MCP.cmd");
  writeFileSync(cmdPath, "@echo off\r\n");
  const fromStartupFile = detectStartCommand({ env, resolveLnk: () => null });
  assert.equal(fromStartupFile?.source, "startup-file");
  assert.ok(fromStartupFile.command.includes("Windows-MCP.cmd"));
  rmSync(cmdPath);
  ok("detect: startup folder file");

  // startup folder .lnk resolved through mock
  const lnkPath = join(startup, "Windows-MCP.lnk");
  writeFileSync(lnkPath, "not-a-real-lnk");
  const fromLnk = detectStartCommand({
    env,
    resolveLnk: () => ({ target: "C:\\Windows\\System32\\cmd.exe", args: '/c "D:\\Tools\\windows-mcp\\start-server.cmd"' }),
  });
  assert.equal(fromLnk?.source, "startup-shortcut");
  assert.equal(fromLnk?.command, 'C:\\Windows\\System32\\cmd.exe /c "D:\\Tools\\windows-mcp\\start-server.cmd"');
  rmSync(lnkPath);
  ok("detect: startup folder shortcut");

  // unreachable shortcut -> falls back to standard path
  writeFileSync(lnkPath, "broken");
  const stdDir = join(home, ".windows-mcp");
  mkdirSync(stdDir, { recursive: true });
  writeFileSync(join(stdDir, "start-server.cmd"), "@echo off\r\n");
  const fromStd = detectStartCommand({ env, resolveLnk: () => null });
  assert.equal(fromStd?.source, "standard-path");
  assert.ok(fromStd.command.includes("start-server.cmd"));
  rmSync(lnkPath);
  ok("detect: standard path fallback");
} finally {
  rmSync(root, { recursive: true, force: true });
}

// --- appendLog / readTail / rotation ---
const logRoot = mkdtempSync(join(tmpdir(), "guard-log-"));
try {
  const logFile = join(logRoot, "guard.log");
  appendLog(logFile, "first line");
  appendLog(logFile, "second line");
  const tail = readTail(logFile, 10);
  assert.equal(tail.length, 2);
  assert.ok(tail[0].endsWith("first line"));
  assert.ok(tail[1].endsWith("second line"));
  ok("appendLog + readTail");

  writeFileSync(logFile, "x".repeat(MAX_LOG_BYTES + 10));
  appendLog(logFile, "after rotate");
  assert.ok(existsSync(`${logFile}.old`), "old log should exist after rotation");
  assert.ok(readFileSync(logFile, "utf8").includes("after rotate"));
  ok("log rotation");
} finally {
  rmSync(logRoot, { recursive: true, force: true });
}

// --- launchDetached ---
const runRoot = mkdtempSync(join(tmpdir(), "guard-run-"));
try {
  const script = join(runRoot, "run.cmd");
  writeFileSync(script, "@echo off\r\n> out.txt echo ok\r\n");
  const res = await launchDetached(`"${script}"`, { cwd: runRoot });
  assert.equal(res.ok, true);
  let found = false;
  for (let i = 0; i < 40; i += 1) {
    if (existsSync(join(runRoot, "out.txt"))) {
      found = true;
      break;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  assert.equal(found, true, "detached script should have run and written out.txt");
  ok("launchDetached");
} finally {
  rmSync(runRoot, { recursive: true, force: true });
}

console.log(`\n${passed} test group(s) passed`);
