"use strict";

const { spawn } = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { WINDOWS_SCREEN_SCRIPT, parseActionResult } = require("./windows-screen");

const REFUSED_TITLE = /password|passcode|\bpin\b|credit card|user account control|windows security/i;

const MAC_LIMIT =
  "On this Mac, clicking and typing in other apps needs Accessibility access, and this unsigned build cannot prompt for it. Screen region capture still needs Screen Recording permission. The accessibility tree (the signed native helper) is not included.";

const LINUX_LIMIT =
  "This Linux session has no input tool Qono can use, and Wayland does not allow global click or type. Region capture still works when the screen can be read.";

function fail(code, detail) {
  return { ok: false, code, detail };
}

function assessAction({ consent, active, action, snapshot }) {
  if (!consent) return fail("consent-required", "Agree before Qono can click or type in another app.");
  if (!active) return fail("not-active", "Activate Qono before it acts. The on-screen indicator has to be showing.");
  if (!action || (action.type !== "click" && action.type !== "type")) {
    return fail("unsupported", "Qono can click or type, one action at a time.");
  }
  if (snapshot && (snapshot.password || snapshot.refused)) {
    return fail("refused-surface", "Qono will not click or type in a password, payment, or system security window.");
  }
  if (snapshot && snapshot.isSelf) return fail("refused-self", "Point Qono at another app first.");
  if (snapshot && snapshot.title && REFUSED_TITLE.test(snapshot.title)) {
    return fail("refused-surface", "Qono will not click or type in a password, payment, or system security window.");
  }
  if (action.type === "type") {
    const text = String(action.text || "");
    if (!text.trim()) return fail("empty-text", "Enter the text to type.");
    if (text.length > 2000) return fail("text-too-long", "That text is too long.");
  }
  if (action.type === "click" && action.target === "point") {
    if (!Number.isFinite(action.x) || !Number.isFinite(action.y)) return fail("bad-point", "Choose a spot on the screen first.");
  }
  return { ok: true };
}

function runProcess(spawnImpl, command, args, timeoutMs) {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawnImpl(command, args, { windowsHide: true });
    } catch (err) {
      resolve({ error: err, stdout: "", stderr: "" });
      return;
    }
    if (!child || typeof child.on !== "function") {
      resolve({ error: new Error("spawn failed"), stdout: "", stderr: "" });
      return;
    }
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // already gone
      }
    }, timeoutMs || 20000);
    if (child.stdout) child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    if (child.stderr) child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ error, stdout, stderr });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
  });
}

function windowsCommand(action) {
  if (action.type === "click" && action.target === "point") return "click-point";
  if (action.type === "click") return "click-focused";
  if (action.type === "type") return "type";
  return "";
}

async function runWindows(action, options) {
  const command = action.command || windowsCommand(action);
  if (!command) return fail("unsupported", "Qono cannot do that action.");
  const spawnImpl = options.spawnImpl || spawn;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "qono-act-"));
  const scriptPath = path.join(dir, "qono-screen.ps1");
  const inputPath = path.join(dir, "input.json");
  const request = {
    command,
    x: action.x,
    y: action.y,
    text: action.type === "type" ? String(action.text || "") : "",
    self: action.self || [],
    store: action.store || "",
  };
  try {
    fs.writeFileSync(scriptPath, WINDOWS_SCREEN_SCRIPT);
    fs.writeFileSync(inputPath, JSON.stringify(request));
    const run = await runProcess(
      spawnImpl,
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", scriptPath, "-InputPath", inputPath],
      20000,
    );
    if (run.error) {
      const missing = run.error.code === "ENOENT";
      return fail(missing ? "input-unavailable" : "windows-error", missing
        ? "PowerShell is not available, so Qono cannot click or type."
        : "Qono could not control that window.");
    }
    const parsed = parseActionResult(run.stdout);
    if (!parsed) return fail("windows-error", "Qono could not control that window.");
    return parsed;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}

function appleString(text) {
  return `"${String(text).replace(/\\/g, "\\\\").replace(/"/g, '\\"')}"`;
}

async function runMac(action, options) {
  if (action.type === "click" && action.target !== "point") {
    return fail("mac-accessibility-limited", MAC_LIMIT);
  }
  const spawnImpl = options.spawnImpl || spawn;
  const args = action.type === "click"
    ? ["-e", `tell application "System Events" to click at {${Math.round(action.x)}, ${Math.round(action.y)}}`]
    : ["-e", `tell application "System Events" to keystroke ${appleString(action.text)}`];
  const run = await runProcess(spawnImpl, "osascript", args, 10000);
  if (run.error || run.code) return fail("mac-accessibility-limited", MAC_LIMIT);
  if (action.type === "click") return { ok: true, code: "clicked", detail: "Clicked the spot you selected." };
  return { ok: true, code: "typed", detail: "Typed into the other app." };
}

async function runLinux(action, options) {
  const spawnImpl = options.spawnImpl || spawn;
  if (action.type === "click" && action.target !== "point") {
    return fail("input-unavailable", LINUX_LIMIT);
  }
  const args = action.type === "click"
    ? ["mousemove", String(Math.round(action.x)), String(Math.round(action.y)), "click", "1"]
    : ["type", "--delay", "12", "--", String(action.text || "")];
  const run = await runProcess(spawnImpl, "xdotool", args, 10000);
  if (run.error || run.code) return fail("input-unavailable", LINUX_LIMIT);
  if (action.type === "click") return { ok: true, code: "clicked", detail: "Clicked the spot you selected." };
  return { ok: true, code: "typed", detail: "Typed into the other app." };
}

function createPlatform(options = {}) {
  const platform = options.platform || process.platform;
  const smoke = options.smoke === true || process.env.QONO_SMOKE === "1";
  if (smoke && options.smoke !== false) {
    return {
      platform,
      async remember() {
        return { ok: true, code: "smoke" };
      },
      async inspect() {
        return null;
      },
      async perform(action) {
        return { ok: true, code: "smoke", detail: "Recorded. No input was sent.", action };
      },
    };
  }
  return {
    platform,
    async remember(info) {
      if (platform !== "win32") return { ok: true, code: "skipped" };
      return runWindows({ command: "remember", self: info.self || [], store: info.store || "" }, options);
    },
    async inspect() {
      return null;
    },
    async perform(action) {
      if (platform === "win32") return runWindows(action, options);
      if (platform === "darwin") return runMac(action, options);
      return runLinux(action, options);
    },
  };
}

module.exports = {
  MAC_LIMIT,
  LINUX_LIMIT,
  REFUSED_TITLE,
  assessAction,
  createPlatform,
  parseActionResult,
  windowsCommand,
};
