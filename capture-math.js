"use strict";

function normalizeRect(x1, y1, x2, y2) {
  const x = Math.min(x1, x2);
  const y = Math.min(y1, y2);
  return {
    x,
    y,
    width: Math.abs(x2 - x1),
    height: Math.abs(y2 - y1),
  };
}

function selectionUsable(rect, min) {
  const floor = min == null ? 8 : min;
  return !!rect && Number.isFinite(rect.width) && Number.isFinite(rect.height) && rect.width >= floor && rect.height >= floor;
}

function clampRect(rect, bounds) {
  const maxW = Math.max(1, Math.round(bounds.width));
  const maxH = Math.max(1, Math.round(bounds.height));
  let x = Math.round(rect.x);
  let y = Math.round(rect.y);
  let width = Math.round(rect.width);
  let height = Math.round(rect.height);
  if (x < 0) {
    width += x;
    x = 0;
  }
  if (y < 0) {
    height += y;
    y = 0;
  }
  if (x >= maxW || y >= maxH || width < 1 || height < 1) return null;
  if (x + width > maxW) width = maxW - x;
  if (y + height > maxH) height = maxH - y;
  if (width < 1 || height < 1) return null;
  return { x, y, width, height };
}

function mapSelectionToImage(selection, rendered, natural) {
  if (!selectionUsable(selection, 1) || !rendered || !natural) return null;
  if (!(rendered.width > 0) || !(rendered.height > 0) || !(natural.width > 0) || !(natural.height > 0)) return null;
  const scaleX = natural.width / rendered.width;
  const scaleY = natural.height / rendered.height;
  return clampRect(
    {
      x: selection.x * scaleX,
      y: selection.y * scaleY,
      width: selection.width * scaleX,
      height: selection.height * scaleY,
    },
    natural,
  );
}

function thumbnailSizeFor(display, maxEdge) {
  const cap = maxEdge || 1600;
  const scale = display && display.scaleFactor > 0 ? display.scaleFactor : 1;
  const physW = Math.max(1, Math.round((display.size.width || 1) * scale));
  const physH = Math.max(1, Math.round((display.size.height || 1) * scale));
  const edge = Math.max(physW, physH);
  const fit = edge > cap ? cap / edge : 1;
  return {
    width: Math.max(1, Math.round(physW * fit)),
    height: Math.max(1, Math.round(physH * fit)),
  };
}

// Windows SendInput / SetCursorPos use physical pixels. macOS and typical
// Linux pointer tools use the same points Electron calls DIP.
function imagePointToScreen(rect, image, display, platform) {
  if (!selectionUsable(rect, 1) || !image || !display || !(image.width > 0) || !(image.height > 0)) return null;
  const cx = (rect.x + rect.width / 2) / image.width;
  const cy = (rect.y + rect.height / 2) / image.height;
  const dipX = display.bounds.x + cx * display.size.width;
  const dipY = display.bounds.y + cy * display.size.height;
  if (platform === "win32") {
    const scale = display.scaleFactor > 0 ? display.scaleFactor : 1;
    return { x: Math.round(dipX * scale), y: Math.round(dipY * scale) };
  }
  return { x: Math.round(dipX), y: Math.round(dipY) };
}

module.exports = {
  normalizeRect,
  selectionUsable,
  clampRect,
  mapSelectionToImage,
  thumbnailSizeFor,
  imagePointToScreen,
};
