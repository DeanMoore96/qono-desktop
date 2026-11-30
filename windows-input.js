"use strict";

const fs = require("node:fs");
const path = require("node:path");

// In-process Win32 calls. Nothing is written as a script and nothing is spawned.
// Password and system-security windows are refused before a click or keystroke.
const REFUSED_TITLE = /password|passcode|\bpin\b|credit card|user account control|windows security/i;
const ES_PASSWORD = 0x0020;
const GWL_STYLE = -16;
const GA_ROOT = 2;

function fail(code, detail) {
  return { ok: false, code, detail };
}

function isSelfHwnd(hwnd, self) {
  const value = String(hwnd || "0");
  return value === "0" || self.has(value);
}

function runWindowsCommand(request, backend) {
  const self = new Set((request.self || []).map((id) => String(id)));
  const command = request.command;

  if (command === "remember") {
    const fg = String(backend.getForegroundWindow() || "0");
    if (!isSelfHwnd(fg, self) && request.store) backend.saveTarget(request.store, fg);
    return { ok: true, code: "remembered", detail: "Target noted." };
  }

  if (command === "click-point") {
    const x = Math.round(Number(request.x));
    const y = Math.round(Number(request.y));
    if (!Number.isFinite(x) || !Number.isFinite(y)) return fail("bad-point", "Choose a spot on the screen first.");
    backend.clickAt(x, y);
    return { ok: true, code: "clicked", detail: "Clicked the spot you selected." };
  }

  if (command !== "click-focused" && command !== "type") {
    return fail("unsupported", "Qono cannot do that action.");
  }

  const stored = request.store ? String(backend.readTarget(request.store) || "") : "";
  if (!stored || isSelfHwnd(stored, self)) {
    return fail("refused-self", "Point Qono at another app first. Click that app, then try again.");
  }
  if (!backend.setForegroundWindow(stored)) {
    return fail("foreground-blocked", "That window did not come forward. If it is running as administrator, Qono cannot control it.");
  }

  const focus = backend.readFocus() || {};
  if (focus.password || (focus.title && REFUSED_TITLE.test(focus.title))) {
    return fail("refused-surface", "Qono will not click or type in a password, payment, or system security window.");
  }

  if (command === "type") {
    const text = String(request.text || "");
    if (!text.trim()) return fail("empty-text", "Enter the text to type.");
    const sent = backend.typeText(text);
    if (!sent) {
      return fail("input-failed", "That window did not accept typing. If it is running as administrator, Qono cannot type into it.");
    }
    return { ok: true, code: "typed", detail: "Typed into the other app." };
  }

  const rect = focus.rect;
  if (!rect || rect.right - rect.left < 2 || rect.bottom - rect.top < 2) {
    return fail("no-target", "Qono could not find a control to click in that app.");
  }
  backend.clickAt(Math.round(rect.left + (rect.right - rect.left) / 2), Math.round(rect.top + (rect.bottom - rect.top) / 2));
  return { ok: true, code: "clicked", detail: "Clicked the focused control." };
}

function readUtf16(buffer) {
  return buffer.toString("utf16le").replace(/\u0000[\s\S]*$/, "");
}

function createWindowsBackend() {
  const koffi = require("koffi");
  const user32 = koffi.load("user32.dll");
  const RECT = koffi.struct("QonoRect", {
    left: "int32",
    top: "int32",
    right: "int32",
    bottom: "int32",
  });
  const MOUSEINPUT = koffi.struct("QonoMouseInput", {
    dx: "int32",
    dy: "int32",
    mouseData: "uint32",
    dwFlags: "uint32",
    time: "uint32",
    dwExtraInfo: "uintptr_t",
  });
  const KEYBDINPUT = koffi.struct("QonoKeybdInput", {
    wVk: "uint16",
    wScan: "uint16",
    dwFlags: "uint32",
    time: "uint32",
    dwExtraInfo: "uintptr_t",
  });
  const INPUTUNION = koffi.union("QonoInputUnion", {
    mi: MOUSEINPUT,
    ki: KEYBDINPUT,
  });
  const INPUT = koffi.struct("QonoInput", {
    type: "uint32",
    u: INPUTUNION,
  });
  const SendInput = user32.func("uint32 __stdcall SendInput(uint32 nInputs, QonoInput *pInputs, int cbSize)");
  const SetCursorPos = user32.func("bool __stdcall SetCursorPos(int X, int Y)");
  const GetForegroundWindow = user32.func("void * __stdcall GetForegroundWindow()");
  const SetForegroundWindow = user32.func("bool __stdcall SetForegroundWindow(void *hWnd)");
  const GetWindowTextW = user32.func("int __stdcall GetWindowTextW(void *hWnd, uint16_t *lpString, int nMaxCount)");
  const GetClassNameW = user32.func("int __stdcall GetClassNameW(void *hWnd, uint16_t *lpClassName, int nMaxCount)");
  const GetWindowRect = user32.func("bool __stdcall GetWindowRect(void *hWnd, QonoRect *lpRect)");
  const GetWindowLongPtrW = user32.func("intptr __stdcall GetWindowLongPtrW(void *hWnd, int nIndex)");
  const GetAncestor = user32.func("void * __stdcall GetAncestor(void *hWnd, uint32 gaFlags)");
  const GetWindowThreadProcessId = user32.func("uint32 __stdcall GetWindowThreadProcessId(void *hWnd, uint32 *lpdwProcessId)");
  const GUITHREADINFO = koffi.struct("QonoGuiThreadInfo", {
    cbSize: "uint32",
    flags: "uint32",
    hwndActive: "void *",
    hwndFocus: "void *",
    hwndCapture: "void *",
    hwndMenuOwner: "void *",
    hwndMoveSize: "void *",
    hwndCaret: "void *",
    rcCaret: RECT,
  });
  const GetGUIThreadInfo = user32.func("bool __stdcall GetGUIThreadInfo(uint32 idThread, QonoGuiThreadInfo *pgui)");
  const inputSize = koffi.sizeof(INPUT);
  const KEYEVENTF_KEYUP = 0x0002;
  const KEYEVENTF_UNICODE = 0x0004;
  const MOUSEEVENTF_LEFTDOWN = 0x0002;
  const MOUSEEVENTF_LEFTUP = 0x0004;
  const INPUT_MOUSE = 0;
  const INPUT_KEYBOARD = 1;

  function hwndToString(hwnd) {
    if (hwnd == null || hwnd === 0) return "0";
    if (typeof hwnd === "bigint") return hwnd.toString();
    return String(hwnd);
  }

  function stringToHwnd(value) {
    try {
      return BigInt(value);
    } catch {
      return 0n;
    }
  }

  function wideText(hwnd, reader) {
    const buf = Buffer.alloc(512);
    const count = reader(hwnd, buf, 256);
    if (!count) return "";
    return readUtf16(buf);
  }

  return {
    getForegroundWindow() {
      return hwndToString(GetForegroundWindow());
    },
    setForegroundWindow(hwnd) {
      return SetForegroundWindow(stringToHwnd(hwnd)) === true;
    },
    clickAt(x, y) {
      SetCursorPos(x, y);
      const down = { dx: 0, dy: 0, mouseData: 0, dwFlags: MOUSEEVENTF_LEFTDOWN, time: 0, dwExtraInfo: 0 };
      const up = { dx: 0, dy: 0, mouseData: 0, dwFlags: MOUSEEVENTF_LEFTUP, time: 0, dwExtraInfo: 0 };
      SendInput(2, [
        { type: INPUT_MOUSE, u: { mi: down } },
        { type: INPUT_MOUSE, u: { mi: up } },
      ], inputSize);
    },
    typeText(text) {
      let sent = 0;
      for (const char of String(text)) {
        const scan = char.charCodeAt(0);
        const down = { wVk: 0, wScan: scan, dwFlags: KEYEVENTF_UNICODE, time: 0, dwExtraInfo: 0 };
        const up = { wVk: 0, wScan: scan, dwFlags: KEYEVENTF_UNICODE | KEYEVENTF_KEYUP, time: 0, dwExtraInfo: 0 };
        sent += SendInput(2, [
          { type: INPUT_KEYBOARD, u: { ki: down } },
          { type: INPUT_KEYBOARD, u: { ki: up } },
        ], inputSize);
      }
      return sent;
    },
    readFocus() {
      const foreground = GetForegroundWindow();
      const thread = GetWindowThreadProcessId(foreground, Buffer.alloc(4));
      const info = { cbSize: koffi.sizeof(GUITHREADINFO) };
      const ok = GetGUIThreadInfo(thread, info);
      const focus = ok && info.hwndFocus ? info.hwndFocus : foreground;
      const root = GetAncestor(focus, GA_ROOT) || foreground;
      const title = wideText(root, GetWindowTextW);
      const className = wideText(focus, GetClassNameW);
      const style = Number(GetWindowLongPtrW(focus, GWL_STYLE)) || 0;
      const password = className === "Edit" && (style & ES_PASSWORD) === ES_PASSWORD;
      const rect = {};
      const haveRect = GetWindowRect(focus, rect);
      return {
        title,
        password,
        rect: haveRect ? rect : null,
      };
    },
    saveTarget(store, hwnd) {
      fs.mkdirSync(path.dirname(store), { recursive: true });
      fs.writeFileSync(store, String(hwnd), "utf8");
    },
    readTarget(store) {
      try {
        return fs.readFileSync(store, "utf8").trim();
      } catch {
        return "";
      }
    },
  };
}

let cachedBackend = null;
function windowsBackend() {
  if (!cachedBackend) cachedBackend = createWindowsBackend();
  return cachedBackend;
}

module.exports = {
  REFUSED_TITLE,
  runWindowsCommand,
  windowsBackend,
};
