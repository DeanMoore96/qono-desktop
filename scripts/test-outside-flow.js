"use strict";

const assert = require("node:assert/strict");
const { spawn } = require("node:child_process");
const fs = require("node:fs");
const http = require("node:http");
const os = require("node:os");
const path = require("node:path");
const electron = require("electron");
const { writeConsent } = require("../consent-store");

const root = path.join(__dirname, "..");
const page = fs.readFileSync(path.join(__dirname, "fixtures", "outside-page.html"));
const png = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==",
  "base64",
);

function dbusEnv() {
  if (process.env.DBUS_SESSION_BUS_ADDRESS && !process.env.DBUS_SESSION_BUS_ADDRESS.startsWith("autolaunch")) return {};
  try {
    const socket = fs.readdirSync("/tmp").find((name) => name.startsWith("dbus-") && fs.statSync(path.join("/tmp", name)).isSocket());
    return socket ? { DBUS_SESSION_BUS_ADDRESS: `unix:path=/tmp/${socket}` } : {};
  } catch {
    return {};
  }
}

function waitFor(child, type, timeoutMs) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error("timed out waiting for " + type)), timeoutMs);
    function onMessage(message) {
      if (!message || message.type !== type) return;
      clearTimeout(timer);
      child.off("message", onMessage);
      resolve(message);
    }
    child.on("message", onMessage);
  });
}

function request(child, message, timeoutMs = 15000) {
  const id = `${Date.now()}-${Math.random()}`;
  const responseType = message.cmd === "eval" ? "eval" : message.cmd === "screenshot" ? "screenshot" : "status";
  const pending = waitFor(child, responseType, timeoutMs);
  child.send({ ...message, id });
  return pending.then((response) => (response.id === id ? response : request(child, message, timeoutMs)));
}

async function poll(child, predicate) {
  const start = Date.now();
  let last = null;
  while (Date.now() - start < 10000) {
    last = await request(child, { cmd: "status" });
    if (predicate(last)) return last;
    await new Promise((resolve) => setTimeout(resolve, 150));
  }
  throw new Error("condition not met: " + JSON.stringify(last));
}

function launch(userData, envUrl) {
  const child = spawn(electron, ["--disable-gpu", "--no-sandbox", root], {
    stdio: ["ignore", "pipe", "pipe", "ipc"],
    env: {
      ...process.env,
      ...dbusEnv(),
      QONO_SMOKE: "1",
      QONO_USER_DATA: userData,
      QONO_URL: envUrl,
    },
  });
  child.stdout.resume();
  child.stderr.resume();
  return child;
}

const server = http.createServer((_req, res) => {
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(page);
});

(async () => {
  const port = await new Promise((resolve) => server.listen(0, "127.0.0.1", () => resolve(server.address().port)));
  const origin = `http://127.0.0.1:${port}/`;
  const userData = fs.mkdtempSync(path.join(os.tmpdir(), "qono-outside-"));
  writeConsent(userData);
  const app = launch(userData, origin);
  try {
    await waitFor(app, "ready", 45000);
    const ready = await poll(app, (status) => status.consentAccepted === true && status.url);
    assert.equal(ready.outsideActive, false);
    assert.equal(ready.tray, true);

    const blocked = await request(app, {
      cmd: "deliver-capture",
      payload: { kind: "text", text: "before activate" },
    });
    assert.equal(blocked.result.code, "not-active");
    assert.equal(blocked.outsideActive, false);

    const inactiveClick = await request(app, { cmd: "outside-action", action: { type: "click", target: "focused" } });
    assert.equal(inactiveClick.result.code, "not-active");

    await request(app, { cmd: "activate-outside" });
    const active = await poll(app, (status) => status.outsideActive === true && status.outsideVisible === true);
    assert.equal(active.tooltip, "Qono is active on your screen");
    assert.ok(active.menu.includes("Stop acting on screen"));

    fs.mkdirSync("/opt/cursor/artifacts", { recursive: true });
    const shot = await request(app, { cmd: "screenshot", target: "outside", path: "/opt/cursor/artifacts/qono-outside.png" });
    assert.equal(shot.ok, true);

    const image = await request(app, {
      cmd: "deliver-capture",
      payload: { kind: "image", name: "qono-crop.jpg", type: "image/jpeg", base64: png.toString("base64") },
    });
    assert.equal(image.result.ok, true, JSON.stringify(image.result));
    const gotImage = await request(app, { cmd: "eval", code: "window.__got[0]" });
    assert.equal(gotImage.result.kind, "image");
    assert.equal(gotImage.result.name, "qono-crop.jpg");
    assert.ok(gotImage.result.size > 0);

    const text = await request(app, {
      cmd: "deliver-capture",
      payload: { kind: "text", text: "He said \"hello\"" },
    });
    assert.equal(text.result.ok, true, JSON.stringify(text.result));
    const gotText = await request(app, { cmd: "eval", code: "window.__got[1]" });
    assert.deepEqual(gotText.result, { kind: "text", text: "He said \"hello\"" });

    const click = await request(app, { cmd: "outside-action", action: { type: "click", target: "focused" } });
    assert.equal(click.result.code, "smoke");
    assert.equal(click.result.detail.includes("No input was sent"), true);

    await request(app, { cmd: "deactivate-outside" });
    const stopped = await poll(app, (status) => status.outsideActive === false && status.outsideVisible === false);
    assert.ok(stopped.menu.includes("Activate Qono"));

    await request(app, { cmd: "withdraw" });
    const withdrawn = await poll(app, (status) => status.consentAccepted === false && status.consentVisible === true);
    const after = await request(app, { cmd: "activate-outside" });
    assert.equal(after.result.code, "consent-required");
    assert.equal(after.outsideActive, false);
    assert.equal(withdrawn.outsideActive, false);
    console.log("outside activation, capture delivery, and consent gate passed");
  } finally {
    if (app.exitCode == null) app.kill("SIGKILL");
    server.close();
    fs.rmSync(userData, { recursive: true, force: true });
  }
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
