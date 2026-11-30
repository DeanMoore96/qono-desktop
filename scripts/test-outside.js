"use strict";

const assert = require("node:assert/strict");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const { assessAction, createPlatform, MAC_LIMIT } = require("../screen-actions");
const { runWindowsCommand } = require("../windows-input");
const {
  ACTIVATE_SHORTCUT,
  shortcutLabel,
  trayTooltip,
  assessCapture,
  normalizeCapture,
} = require("../outside-mode");
const {
  normalizeRect,
  selectionUsable,
  mapSelectionToImage,
  thumbnailSizeFor,
  imagePointToScreen,
} = require("../capture-math");
const { buildDeliveryScript } = require("../page-delivery");

assert.equal(ACTIVATE_SHORTCUT, "CommandOrControl+Shift+Q");
assert.equal(shortcutLabel("darwin"), "Command-Shift-Q");
assert.equal(shortcutLabel("win32"), "Ctrl+Shift+Q");
assert.equal(trayTooltip({ shareActive: false, outsideActive: true, updateReady: false }), "Qono is active on your screen");
assert.equal(trayTooltip({ shareActive: true, outsideActive: false, updateReady: true }), "Qono: screen sharing on — update ready");

assert.equal(assessCapture({ consent: false, active: true }).code, "consent-required");
assert.equal(assessCapture({ consent: true, active: false }).code, "not-active");
assert.equal(assessCapture({ consent: true, active: true }).ok, true);

assert.equal(normalizeCapture({ kind: "image", type: "image/svg+xml", base64: "abc" }).code, "bad-type");
assert.equal(normalizeCapture({ kind: "text", text: "   " }).code, "empty-text");
const textCapture = normalizeCapture({ kind: "text", text: "  hello \u0000 there  " });
assert.equal(textCapture.payload.text, "hello  there");
const imageCapture = normalizeCapture({
  kind: "image",
  type: "image/jpg",
  name: "../secret qono.png",
  base64: "aGVsbG8=",
});
assert.equal(imageCapture.payload.type, "image/jpeg");
assert.equal(imageCapture.payload.name, "secretqono.png");

assert.deepEqual(normalizeRect(8, 4, 2, 10), { x: 2, y: 4, width: 6, height: 6 });
assert.equal(selectionUsable({ width: 7, height: 20 }), false);
assert.equal(selectionUsable({ width: 8, height: 8 }), true);
const mapped = mapSelectionToImage(
  { x: 10, y: 20, width: 30, height: 40 },
  { width: 100, height: 200 },
  { width: 1000, height: 400 },
);
assert.deepEqual(mapped, { x: 100, y: 40, width: 300, height: 80 });
assert.deepEqual(thumbnailSizeFor({ size: { width: 800, height: 600 }, scaleFactor: 2 }, 1000), { width: 1000, height: 750 });
assert.deepEqual(
  imagePointToScreen(
    { x: 0, y: 0, width: 100, height: 50 },
    { width: 200, height: 100 },
    { bounds: { x: 10, y: 20 }, size: { width: 200, height: 100 }, scaleFactor: 2 },
    "win32",
  ),
  { x: 120, y: 90 },
);
assert.deepEqual(
  imagePointToScreen(
    { x: 0, y: 0, width: 100, height: 50 },
    { width: 200, height: 100 },
    { bounds: { x: 10, y: 20 }, size: { width: 200, height: 100 }, scaleFactor: 2 },
    "darwin",
  ),
  { x: 60, y: 45 },
);

assert.equal(assessAction({ consent: false, active: true, action: { type: "click", target: "focused" } }).code, "consent-required");
assert.equal(assessAction({ consent: true, active: false, action: { type: "type", text: "hi" } }).code, "not-active");
assert.equal(assessAction({
  consent: true,
  active: true,
  action: { type: "type", text: "secret" },
  snapshot: { password: true },
}).code, "refused-surface");
assert.equal(assessAction({
  consent: true,
  active: true,
  action: { type: "click", target: "focused" },
  snapshot: { title: "Windows Security" },
}).code, "refused-surface");
assert.equal(assessAction({
  consent: true,
  active: true,
  action: { type: "click", target: "point", x: 3, y: 4 },
}).ok, true);
assert.equal(assessAction({
  consent: true,
  active: true,
  action: { type: "click", target: "point" },
}).code, "bad-point");

const actionSource = fs.readFileSync(path.join(__dirname, "..", "screen-actions.js"), "utf8");
const inputSource = fs.readFileSync(path.join(__dirname, "..", "windows-input.js"), "utf8");
assert.equal(actionSource.includes("powershell"), false);
assert.equal(inputSource.includes("powershell"), false);
assert.equal(inputSource.includes("SetWindowsHookEx"), false);
assert.equal(inputSource.includes("SendInput"), true);
assert.equal(fs.existsSync(path.join(__dirname, "..", "windows-screen.js")), false);

function deferredSpawn({ stdout = "", code = 0, error = null, onSpawn } = {}) {
  return (command, args) => {
    if (onSpawn) onSpawn(command, args);
    let onData = null;
    let onClose = null;
    let onError = null;
    const child = {
      stdout: { on(event, fn) { if (event === "data") onData = fn; } },
      stderr: { on() {} },
      on(event, fn) {
        if (event === "close") onClose = fn;
        if (event === "error") onError = fn;
      },
      kill() {},
    };
    setImmediate(() => {
      if (error) {
        if (onError) onError(error);
        return;
      }
      if (stdout && onData) onData(stdout);
      if (onClose) onClose(code);
    });
    return child;
  };
}

(async () => {
  let macArgs = null;
  const macOk = createPlatform({
    platform: "darwin",
    smoke: false,
    spawnImpl: deferredSpawn({
      onSpawn(_command, args) { macArgs = args; },
    }),
  });
  const clicked = await macOk.perform({ type: "click", target: "point", x: 10.2, y: 20.8 });
  assert.equal(clicked.code, "clicked");
  assert.match(macArgs.join(" "), /click at \{10, 21\}/);
  const macBlocked = createPlatform({
    platform: "darwin",
    smoke: false,
    spawnImpl: deferredSpawn({ code: 1 }),
  });
  const limited = await macBlocked.perform({ type: "type", text: "hi" });
  assert.equal(limited.code, "mac-accessibility-limited");
  assert.equal(limited.detail, MAC_LIMIT);
  const focused = await macBlocked.perform({ type: "click", target: "focused" });
  assert.equal(focused.code, "mac-accessibility-limited");

  const linux = createPlatform({
    platform: "linux",
    smoke: false,
    spawnImpl: deferredSpawn({ error: Object.assign(new Error("missing"), { code: "ENOENT" }) }),
  });
  const missing = await linux.perform({ type: "click", target: "point", x: 1, y: 2 });
  assert.equal(missing.code, "input-unavailable");

  const windows = createPlatform({
    platform: "win32",
    smoke: false,
    windowsImpl(request) {
      assert.equal(request.command, "type");
      assert.equal(request.text, "hello");
      return { ok: true, code: "typed", detail: "Typed into the other app." };
    },
  });
  const typed = await windows.perform({ type: "type", text: "hello", self: ["1"], store: "target.txt" });
  assert.equal(typed.code, "typed");

  const memory = { target: "" };
  const calls = [];
  const backend = {
    getForegroundWindow() { return "42"; },
    setForegroundWindow(hwnd) { calls.push(["focus", hwnd]); return true; },
    clickAt(x, y) { calls.push(["click", x, y]); },
    typeText(text) { calls.push(["type", text]); return text.length * 2; },
    readFocus() { return { title: "Notepad", password: false, rect: { left: 10, top: 20, right: 30, bottom: 40 } }; },
    saveTarget(_store, hwnd) { memory.target = hwnd; },
    readTarget() { return memory.target; },
  };
  assert.equal(runWindowsCommand({ command: "remember", self: ["7"], store: "t" }, backend).code, "remembered");
  assert.equal(memory.target, "42");
  assert.equal(runWindowsCommand({ command: "click-point", x: 4, y: 5, self: ["7"] }, backend).code, "clicked");
  assert.deepEqual(calls[0], ["click", 4, 5]);
  memory.target = "42";
  assert.equal(runWindowsCommand({ command: "type", text: "Hi", self: ["7"], store: "t" }, backend).code, "typed");
  const locked = Object.assign({}, backend, { readFocus: () => ({ title: "Windows Security", password: false, rect: null }) });
  assert.equal(runWindowsCommand({ command: "click-focused", self: ["7"], store: "t" }, locked).code, "refused-surface");
  const secret = Object.assign({}, backend, { readFocus: () => ({ title: "Edit", password: true, rect: { left: 0, top: 0, right: 8, bottom: 8 } }) });
  assert.equal(runWindowsCommand({ command: "type", text: "pw", self: ["7"], store: "t" }, secret).code, "refused-surface");

  const seen = [];
  class DataTransfer {
    constructor() {
      this._files = [];
      this.items = { add: (file) => this._files.push(file) };
    }
    get files() { return this._files; }
  }
  class FakeFile {
    constructor(parts, name, options) {
      this.parts = parts;
      this.name = name;
      this.type = options.type;
      this.size = parts[0].length;
    }
  }
  function makeImageDoc() {
    const input = {
      tagName: "INPUT",
      accept: "image/*",
      parentElement: { textContent: "or a screenshot of the display" },
      files: null,
      getAttribute(name) { return name === "accept" ? this.accept : null; },
      dispatchEvent(event) {
        event.target = this;
        seen.push({ name: this.files[0].name, type: this.files[0].type, size: this.files[0].size });
        return true;
      },
    };
    return {
      querySelectorAll() { return [input]; },
      querySelector() { return null; },
      dispatchEvent() { return true; },
    };
  }
  const imageScript = buildDeliveryScript({
    kind: "image",
    name: "qono-crop.jpg",
    type: "image/jpeg",
    base64: Buffer.from("image-bytes").toString("base64"),
  });
  const imageResult = await vm.runInNewContext(imageScript, {
    atob,
    File: FakeFile,
    DataTransfer,
    CustomEvent: function CustomEvent() {},
    Event: function Event(type) { this.type = type; },
    document: makeImageDoc(),
    window: {},
    setTimeout,
  });
  assert.equal(imageResult.code, "delivered-image");
  assert.equal(seen[0].name, "qono-crop.jpg");
  assert.equal(seen[0].size, "image-bytes".length);

  const submitted = [];
  const ask = {
    tagName: "INPUT",
    value: "",
    form: {
      requestSubmit() { submitted.push(ask.value); },
    },
    dispatchEvent() { return true; },
  };
  const textScript = buildDeliveryScript({ kind: "text", text: "He said \"hello\"" });
  const textResult = await vm.runInNewContext(textScript, {
    atob,
    CustomEvent: function CustomEvent() {},
    Event: function Event(type) { this.type = type; },
    HTMLInputElement: { prototype: {} },
    document: {
      querySelectorAll() { return []; },
      querySelector() { return ask; },
      dispatchEvent() { return true; },
    },
    window: { HTMLInputElement: { prototype: {} } },
    setTimeout,
  });
  assert.equal(textResult.code, "delivered-text");
  assert.deepEqual(submitted, ["He said \"hello\""]);

  const missingTarget = await vm.runInNewContext(buildDeliveryScript({ kind: "text", text: "hi" }), {
    atob,
    CustomEvent: function CustomEvent() {},
    Event: function Event() {},
    document: { querySelectorAll() { return []; }, querySelector() { return null; }, dispatchEvent() { return true; } },
    window: {},
    setTimeout,
  });
  assert.equal(missingTarget.code, "no-target");

  console.log("outside-window tests passed");
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
