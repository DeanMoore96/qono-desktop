"use strict";

// Runs in the qono.net page (main world) via executeJavaScript. The page is
// not modified in Base44. A region capture or dropped image is handed to the
// existing "upload a screenshot" file input, which sends it to the model the
// user connected. Dropped text is submitted through the Ask Qono field.
function buildDeliveryScript(payload) {
  return `(async () => {
    const payload = ${JSON.stringify(payload)};
    function result(ok, code, extra) {
      const out = { ok: !!ok, code: code };
      if (extra) Object.assign(out, extra);
      return out;
    }
    if (!payload || (payload.kind !== "image" && payload.kind !== "text")) return result(false, "bad-payload");
    const notice = { kind: payload.kind, name: payload.name || "", type: payload.type || "", at: Date.now() };
    try { window.__qonoDesktopCapture = notice; } catch (err) {}
    try { window.dispatchEvent(new CustomEvent("qono-desktop-capture", { detail: notice })); } catch (err) {}
    if (payload.kind === "image") {
      if (!payload.base64 || !payload.type) return result(false, "bad-payload");
      const binary = atob(payload.base64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
      const file = new File([bytes], payload.name || "qono-capture.jpg", { type: payload.type });
      const inputs = Array.prototype.slice.call(document.querySelectorAll("input[type='file']"));
      function acceptsImage(el) {
        return String(el.getAttribute("accept") || "").indexOf("image") !== -1;
      }
      let input = null;
      for (let i = 0; i < inputs.length; i += 1) {
        const parentText = inputs[i].parentElement && inputs[i].parentElement.textContent || "";
        if (acceptsImage(inputs[i]) && parentText.indexOf("or a screenshot") !== -1) {
          input = inputs[i];
          break;
        }
      }
      if (!input) {
        for (let i = 0; i < inputs.length; i += 1) {
          if (acceptsImage(inputs[i])) { input = inputs[i]; break; }
        }
      }
      if (!input || typeof DataTransfer !== "function") return result(false, "no-target");
      const transfer = new DataTransfer();
      transfer.items.add(file);
      input.files = transfer.files;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return result(true, "delivered-image", { name: file.name });
    }
    const text = String(payload.text || "").trim();
    if (!text) return result(false, "empty-text");
    const ask = document.querySelector("input[aria-label='Ask Qono'], textarea[aria-label='Ask Qono']");
    if (!ask) return result(false, "no-target");
    const proto = ask.tagName === "TEXTAREA" ? window.HTMLTextAreaElement.prototype : window.HTMLInputElement.prototype;
    const setter = Object.getOwnPropertyDescriptor(proto, "value");
    try {
      if (setter && setter.set) setter.set.call(ask, text);
      else ask.value = text;
    } catch (err) {
      ask.value = text;
    }
    ask.dispatchEvent(new Event("input", { bubbles: true }));
    const form = ask.form || (ask.closest && ask.closest("form"));
    if (form && typeof form.requestSubmit === "function") {
      await new Promise((resolve) => setTimeout(resolve, 30));
      form.requestSubmit();
      return result(true, "delivered-text", { submitted: true });
    }
    return result(true, "delivered-text", { submitted: false });
  })()`;
}

module.exports = { buildDeliveryScript };
