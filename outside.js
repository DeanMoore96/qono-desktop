"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { ACTIVATE_SHORTCUT, shortcutLabel, assessCapture, normalizeCapture } = require("./outside-mode");
const { assessAction, createPlatform } = require("./screen-actions");
const {
  mapSelectionToImage,
  selectionUsable,
  thumbnailSizeFor,
  imagePointToScreen,
} = require("./capture-math");

function hwndString(win) {
  if (!win || win.isDestroyed()) return "";
  try {
    const buf = win.getNativeWindowHandle();
    if (!buf || !buf.length) return "";
    if (buf.length >= 8) return buf.readBigUInt64LE(0).toString();
    return buf.readUInt32LE(0).toString();
  } catch {
    return "";
  }
}

function jpegPayload(nativeImage, image, name) {
  if (!image || image.isEmpty()) return null;
  const size = image.getSize();
  if (!size.width || !size.height) return null;
  let next = image;
  if (size.width > 1280) {
    const height = Math.max(1, Math.round((size.height * 1280) / size.width));
    next = image.resize({ width: 1280, height, quality: "good" });
  }
  return {
    kind: "image",
    name,
    type: "image/jpeg",
    base64: next.toJPEG(72).toString("base64"),
  };
}

function createOutside(ctx) {
  const platform = createPlatform({ platform: ctx.platform, smoke: ctx.smoke });
  let active = false;
  let shortcutRegistered = false;
  let targetWin = null;
  let cropWin = null;
  let cropDisplay = null;
  let cropImage = null;
  let attached = false;

  function selfHwnds() {
    return [hwndString(targetWin), hwndString(cropWin), hwndString(ctx.getMainWindow()), hwndString(ctx.getConsentWindow())].filter(Boolean);
  }

  function storePath() {
    return path.join(ctx.userDataDir(), "outside-target.txt");
  }

  function audit(action, result) {
    try {
      const dir = path.join(ctx.userDataDir(), "logs");
      fs.mkdirSync(dir, { recursive: true });
      const line = JSON.stringify({
        at: new Date().toISOString(),
        type: action.type,
        target: action.target || "",
        textLength: action.type === "type" ? String(action.text || "").length : 0,
        ok: !!result.ok,
        code: result.code || "",
      });
      fs.appendFileSync(path.join(dir, "outside-audit.log"), line + "\n");
    } catch (err) {
      ctx.log("warn", "outside audit failed", err);
    }
  }

  function pushStatus(text) {
    if (!targetWin || targetWin.isDestroyed()) return;
    targetWin.webContents.send("qono-outside-status", { active, text });
  }

  function changed() {
    if (typeof ctx.onActiveChange === "function") ctx.onActiveChange();
  }

  async function remember() {
    try {
      await platform.remember({ self: selfHwnds(), store: storePath() });
    } catch (err) {
      ctx.log("warn", "outside remember failed", err);
    }
  }

  function closeCrop() {
    cropDisplay = null;
    cropImage = null;
    if (!cropWin || cropWin.isDestroyed()) {
      cropWin = null;
      return;
    }
    const win = cropWin;
    cropWin = null;
    win.removeAllListeners("close");
    win.destroy();
  }

  function destroyTarget() {
    if (!targetWin || targetWin.isDestroyed()) {
      targetWin = null;
      return;
    }
    const win = targetWin;
    targetWin = null;
    win.removeAllListeners("close");
    win.destroy();
  }

  function showTarget() {
    if (targetWin && !targetWin.isDestroyed()) {
      targetWin.showInactive();
      return;
    }
    const cursor = ctx.screen.getCursorScreenPoint();
    const display = ctx.screen.getDisplayNearestPoint(cursor);
    const width = 360;
    const height = 400;
    const x = Math.round(display.workArea.x + display.workArea.width - width - 16);
    const y = Math.round(display.workArea.y + display.workArea.height - height - 16);
    targetWin = new ctx.BrowserWindow({
      width,
      height,
      x,
      y,
      frame: false,
      resizable: false,
      maximizable: false,
      minimizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      title: "Qono is active",
      backgroundColor: "#12121a",
      webPreferences: {
        preload: path.join(__dirname, "outside-preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const win = targetWin;
    win.setMenu(null);
    win.setAlwaysOnTop(true, "screen-saver");
    try {
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    } catch {
      // Not supported on every platform.
    }
    win.on("blur", () => {
      remember();
    });
    win.on("close", (event) => {
      if (ctx.isQuitting()) return;
      event.preventDefault();
      deactivate();
    });
    win.on("closed", () => {
      if (targetWin === win) targetWin = null;
    });
    win.once("ready-to-show", () => {
      if (!win.isDestroyed()) win.showInactive();
    });
    win.loadFile(path.join(__dirname, "outside.html"), {
      query: { shortcut: shortcutLabel(ctx.platform) },
    });
  }

  async function activate() {
    if (!ctx.consentAccepted()) {
      ctx.showConsent();
      return { ok: false, code: "consent-required", detail: "Agree before Qono can work outside its window." };
    }
    await remember();
    active = true;
    showTarget();
    changed();
    ctx.log("info", "outside-active");
    return { ok: true, code: "active", detail: "Qono is active on your screen." };
  }

  function deactivate() {
    const was = active || targetWin || cropWin;
    active = false;
    closeCrop();
    destroyTarget();
    if (was) {
      changed();
      ctx.log("info", "outside-stopped");
    }
    return { ok: true, code: "stopped", detail: "Qono stopped acting outside its window." };
  }

  function toggle() {
    if (active) return deactivate();
    return activate();
  }

  function grant() {
    if (!ctx.consentAccepted()) return false;
    if (shortcutRegistered) return true;
    shortcutRegistered = ctx.globalShortcut.register(ACTIVATE_SHORTCUT, () => {
      toggle();
    });
    ctx.log("info", "outside-shortcut", shortcutRegistered);
    return shortcutRegistered;
  }

  function revoke() {
    deactivate();
    if (shortcutRegistered) {
      ctx.globalShortcut.unregister(ACTIVATE_SHORTCUT);
      shortcutRegistered = false;
    }
  }

  async function captureDisplay() {
    const cursor = ctx.screen.getCursorScreenPoint();
    const display = ctx.screen.getDisplayNearestPoint(cursor);
    const thumb = thumbnailSizeFor(display);
    let sources;
    try {
      sources = await ctx.desktopCapturer.getSources({
        types: ["screen"],
        thumbnailSize: thumb,
        fetchWindowIcons: false,
      });
    } catch (err) {
      ctx.log("warn", "screen capture failed", err);
      return { error: "Qono could not read the screen. Allow screen access for Qono, then try again." };
    }
    const source = (sources || []).find((item) => String(item.display_id) === String(display.id)) || (sources || [])[0];
    if (!source || !source.thumbnail || source.thumbnail.isEmpty()) {
      return { error: "Screen access was not granted, so Qono could not read the screen." };
    }
    return { display, image: source.thumbnail };
  }

  async function hideForCapture() {
    if (targetWin && !targetWin.isDestroyed()) targetWin.hide();
    await new Promise((resolve) => setTimeout(resolve, 80));
  }

  function showAfterCapture() {
    if (active && targetWin && !targetWin.isDestroyed()) targetWin.showInactive();
  }

  function rectFromPage(raw, image) {
    if (!raw || !image) return null;
    const rendered = { width: Number(raw.renderedWidth), height: Number(raw.renderedHeight) };
    const selection = {
      x: Number(raw.x),
      y: Number(raw.y),
      width: Number(raw.width),
      height: Number(raw.height),
    };
    if (!selectionUsable(selection)) return null;
    const size = image.getSize();
    return mapSelectionToImage(selection, rendered, size);
  }

  async function openCrop(image, display) {
    closeCrop();
    cropDisplay = display;
    cropImage = image;
    cropWin = new ctx.BrowserWindow({
      x: display.bounds.x,
      y: display.bounds.y,
      width: display.bounds.width,
      height: display.bounds.height,
      frame: false,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      skipTaskbar: true,
      alwaysOnTop: true,
      show: false,
      title: "Qono is selecting a region",
      backgroundColor: "#07070b",
      webPreferences: {
        preload: path.join(__dirname, "crop-preload.js"),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    });
    const win = cropWin;
    win.setMenu(null);
    win.setAlwaysOnTop(true, "screen-saver");
    win.on("closed", () => {
      if (cropWin === win) cropWin = null;
    });
    const dataUrl = image.toDataURL();
    win.webContents.once("did-finish-load", () => {
      if (!win.isDestroyed()) win.webContents.send("qono-crop-image", dataUrl);
    });
    win.once("ready-to-show", () => {
      if (!win.isDestroyed()) win.show();
    });
    win.loadFile(path.join(__dirname, "crop.html"));
  }

  async function sendCapture(payload, emptyDetail) {
    const gate = assessCapture({ consent: ctx.consentAccepted(), active });
    if (!gate.ok) return gate;
    const normalized = normalizeCapture(payload);
    if (!normalized.ok) return normalized;
    const result = await ctx.deliverToPage(normalized.payload);
    const detail = result && result.ok
      ? "Sent to Qono. Open Qono to see the reply from the model you connected."
      : (result && result.detail) || emptyDetail || "Qono could not hand that to the page. Open Qono and try again.";
    ctx.log("info", "outside-deliver", result && result.code);
    return Object.assign({}, result, { detail });
  }

  async function perform(action) {
    const snapshot = await platform.inspect();
    const decision = assessAction({
      consent: ctx.consentAccepted(),
      active,
      action,
      snapshot,
    });
    if (!decision.ok) return decision;
    const prepared = Object.assign({}, action, { self: selfHwnds(), store: storePath() });
    let result;
    try {
      result = await platform.perform(prepared);
    } catch (err) {
      ctx.log("error", "outside action failed", err);
      result = { ok: false, code: "action-failed", detail: "Qono could not do that." };
    }
    audit(prepared, result);
    ctx.log("info", "outside-action", action.type, result && result.code);
    return result;
  }

  function attach() {
    if (attached) return;
    attached = true;
    const ipc = ctx.ipcMain;
    ipc.handle("qono-outside-drop", (_event, payload) => sendCapture(payload));
    ipc.handle("qono-outside-read", async () => {
      const gate = assessCapture({ consent: ctx.consentAccepted(), active });
      if (!gate.ok) return gate;
      await hideForCapture();
      const shot = await captureDisplay();
      showAfterCapture();
      if (shot.error) return { ok: false, code: "screen-denied", detail: shot.error };
      const payload = jpegPayload(ctx.nativeImage, shot.image, "qono-screen.jpg");
      if (!payload) return { ok: false, code: "screen-denied", detail: "Qono could not read the screen." };
      return sendCapture(payload);
    });
    ipc.handle("qono-outside-crop", async () => {
      const gate = assessCapture({ consent: ctx.consentAccepted(), active });
      if (!gate.ok) return gate;
      await hideForCapture();
      const shot = await captureDisplay();
      if (shot.error) {
        showAfterCapture();
        return { ok: false, code: "screen-denied", detail: shot.error };
      }
      await openCrop(shot.image, shot.display);
      return { ok: true, code: "cropping", detail: "Drag around the area Qono should see." };
    });
    ipc.handle("qono-outside-type", (_event, body) => perform({ type: "type", text: body && body.text }));
    ipc.handle("qono-outside-click", () => perform({ type: "click", target: "focused" }));
    ipc.handle("qono-outside-stop", () => deactivate());
    ipc.handle("qono-outside-open", () => {
      ctx.showMainWindow();
      return { ok: true, code: "opened", detail: "Qono is open." };
    });
    ipc.handle("qono-crop-cancel", () => {
      if (cropWin && !cropWin.isDestroyed()) cropWin.hide();
      const result = { ok: true, code: "cancelled", detail: "Region capture cancelled." };
      closeCrop();
      showAfterCapture();
      pushStatus(result.detail);
      return result;
    });
    ipc.handle("qono-crop-send", async (_event, raw) => {
      const rect = rectFromPage(raw, cropImage);
      const image = cropImage;
      if (cropWin && !cropWin.isDestroyed()) cropWin.hide();
      let result;
      if (!rect || !image) result = { ok: false, code: "bad-region", detail: "Drag a larger area, then send it." };
      else {
        const cropped = image.crop(rect);
        const payload = jpegPayload(ctx.nativeImage, cropped, "qono-crop.jpg");
        result = payload
          ? await sendCapture(payload)
          : { ok: false, code: "bad-region", detail: "Qono could not use that region." };
      }
      closeCrop();
      showAfterCapture();
      pushStatus(result.detail);
      return result;
    });
    ipc.handle("qono-crop-click", async (_event, raw) => {
      const rect = rectFromPage(raw, cropImage);
      const image = cropImage;
      const display = cropDisplay;
      if (cropWin && !cropWin.isDestroyed()) cropWin.hide();
      let result;
      if (!rect || !image || !display) {
        result = { ok: false, code: "bad-region", detail: "Drag a larger area, then choose the spot." };
      } else {
        const point = imagePointToScreen(rect, image.getSize(), display, ctx.platform);
        if (!point) result = { ok: false, code: "bad-point", detail: "Qono could not place that click." };
        else {
          if (targetWin && !targetWin.isDestroyed()) targetWin.hide();
          result = await perform({ type: "click", target: "point", x: point.x, y: point.y });
        }
      }
      closeCrop();
      showAfterCapture();
      pushStatus(result.detail);
      return result;
    });
  }

  return {
    shortcut: ACTIVATE_SHORTCUT,
    attach,
    grant,
    revoke,
    activate,
    deactivate,
    toggle,
    isActive: () => active,
    isVisible: () => !!(targetWin && !targetWin.isDestroyed() && targetWin.isVisible()) || !!(cropWin && !cropWin.isDestroyed() && cropWin.isVisible()),
    windowForShot() {
      if (cropWin && !cropWin.isDestroyed() && cropWin.isVisible()) return cropWin;
      if (targetWin && !targetWin.isDestroyed() && targetWin.isVisible()) return targetWin;
      return null;
    },
    shortcutRegistered: () => shortcutRegistered,
    perform,
    sendCapture,
  };
}

module.exports = { createOutside, hwndString, jpegPayload };
