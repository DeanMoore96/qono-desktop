"use strict";

// Activation shortcut. Registered only after consent. Tray click activates;
// the shortcut toggles the floating target.
const ACTIVATE_SHORTCUT = "CommandOrControl+Shift+Q";

const IMAGE_TYPES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const MAX_IMAGE_CHARS = 12_000_000;
const MAX_TEXT_CHARS = 8000;

function shortcutLabel(platform) {
  return platform === "darwin" ? "Command-Shift-Q" : "Ctrl+Shift+Q";
}

function trayTooltip({ shareActive, outsideActive, updateReady }) {
  let tip = "Qono";
  if (shareActive && outsideActive) tip = "Qono is active on your screen — sharing on";
  else if (outsideActive) tip = "Qono is active on your screen";
  else if (shareActive) tip = "Qono: screen sharing on";
  if (updateReady) tip += " — update ready";
  return tip.slice(0, 127);
}

function fail(code, detail) {
  return { ok: false, code, detail };
}

function assessCapture({ consent, active }) {
  if (!consent) return fail("consent-required", "Agree before Qono can read the screen or take a capture.");
  if (!active) return fail("not-active", "Activate Qono before sending a capture.");
  return { ok: true };
}

function safeImageName(name, fallback) {
  const base = String(name || "")
    .split(/[/\\]/)
    .pop();
  const cleaned = base.replace(/[^A-Za-z0-9._-]/g, "").slice(0, 80);
  return cleaned || fallback;
}

function normalizeCapture(payload) {
  if (!payload || typeof payload !== "object") return fail("bad-payload", "Nothing to send.");
  if (payload.kind === "text") {
    const text = String(payload.text || "").replace(/\u0000/g, "").trim();
    if (!text) return fail("empty-text", "That drop had no text.");
    if (text.length > MAX_TEXT_CHARS) return fail("text-too-long", "That text is too long.");
    return { ok: true, payload: { kind: "text", text } };
  }
  if (payload.kind === "image") {
    const type = payload.type === "image/jpg" ? "image/jpeg" : String(payload.type || "");
    if (type === "image/svg+xml") return fail("bad-type", "Qono does not take SVG files.");
    if (!IMAGE_TYPES.has(type)) return fail("bad-type", "Drop a PNG, JPEG, GIF, or WebP image.");
    const base64 = String(payload.base64 || "").replace(/\s/g, "");
    if (!base64 || base64.length > MAX_IMAGE_CHARS) return fail("bad-image", "That image is empty or too large.");
    if (!/^[A-Za-z0-9+/=]+$/.test(base64)) return fail("bad-image", "That image could not be read.");
    const fallback = type === "image/png" ? "qono-drop.png" : "qono-drop.jpg";
    return {
      ok: true,
      payload: {
        kind: "image",
        name: safeImageName(payload.name, fallback),
        type,
        base64,
      },
    };
  }
  return fail("bad-payload", "Qono can send an image or text.");
}

module.exports = {
  ACTIVATE_SHORTCUT,
  IMAGE_TYPES,
  shortcutLabel,
  trayTooltip,
  assessCapture,
  normalizeCapture,
  safeImageName,
};
