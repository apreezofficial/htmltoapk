import { parse, type DefaultTreeAdapterTypes as T } from "parse5";
import { scanJs } from "./javascript.js";
import { classifyUrl } from "./net.js";
import type { Sink } from "./types.js";

const PAYMENT_OR_CARD = /pass(word|wd)?|card.?num|cc-number|cc-csc|cvv|cvc|\bssn/i;

const attr = (el: T.Element, name: string) => el.attrs.find((a) => a.name === name)?.value;

function elements(node: T.Node, out: T.Element[] = []): T.Element[] {
  if ("tagName" in node) out.push(node);
  const children = "content" in node ? node.content.childNodes : "childNodes" in node ? node.childNodes : [];
  for (const child of children) elements(child, out);
  return out;
}

export function scanHtml(source: string, file: string, allowed: readonly string[], sink: Sink): void {
  for (const el of elements(parse(source, { sourceCodeLocationInfo: true }))) {
    const line = el.sourceCodeLocation?.startLine;
    const show = () => `<${el.tagName} ${el.attrs.map((a) => `${a.name}="${a.value}"`).join(" ")}>`.slice(0, 200);
    const offset = (line ?? 1) - 1;

    for (const a of el.attrs) {
      if (a.name.startsWith("on") && a.value.trim()) scanJs(a.value, file, offset, allowed, sink);
      else if (/^javascript:/i.test(a.value.trim()) && !/^javascript:\s*(void\s*\(?0\)?)?;?$/i.test(a.value.trim())) {
        let code = a.value.trim().slice(11);
        try { code = decodeURIComponent(code); } catch { /* keep raw */ }
        scanJs(code, file, offset, allowed, sink);
      }
    }

    if (el.tagName === "script") {
      const type = (attr(el, "type") ?? "").toLowerCase();
      const src = attr(el, "src");
      if (src !== undefined) {
        const kind = classifyUrl(src, allowed);
        if (kind === "insecure") sink.add("HTML-REMOTE-SCRIPT", file, line, show(), { severity: "high", confidence: "high" });
        else if ((kind === "external" || kind === "allowed") && !attr(el, "integrity")) sink.add("HTML-REMOTE-SCRIPT", file, line, show());
      } else if (type === "" || type === "module" || /(java|ecma)script/.test(type)) {
        const text = el.childNodes[0];
        if (text && "value" in text) scanJs(text.value, file, (text.sourceCodeLocation?.startLine ?? 1) - 1, allowed, sink);
      }
    }

    if (el.tagName === "form" || attr(el, "formaction") !== undefined) {
      const action = attr(el, el.tagName === "form" ? "action" : "formaction");
      const kind = classifyUrl(action, allowed);
      const scope = el.tagName === "form" ? elements(el) : [el];
      const sensitive = scope.some((c) => c.tagName === "input" &&
        (attr(c, "type")?.toLowerCase() === "password" || PAYMENT_OR_CARD.test(`${attr(c, "name")} ${attr(c, "autocomplete")}`)));
      if (kind === "insecure") {
        if (sensitive) sink.add("HTML-INSECURE-FORM", file, line, show());
        else sink.add("NET-INSECURE", file, line, show());
      } else if (kind === "external") {
        sink.add(sensitive ? "HTML-EXTERNAL-CREDENTIAL-FORM" : "HTML-EXTERNAL-FORM", file, line, show());
      }
    }

    if (el.tagName === "iframe") {
      const kind = classifyUrl(attr(el, "src"), allowed);
      const style = (attr(el, "style") ?? "").replace(/\s/g, "").toLowerCase();
      const hidden = attr(el, "hidden") !== undefined || /display:none|visibility:hidden|opacity:0(;|$)/.test(style)
        || ["0", "1"].includes(attr(el, "width") ?? "") || ["0", "1"].includes(attr(el, "height") ?? "");
      if (hidden && (kind === "external" || kind === "insecure")) sink.add("HTML-HIDDEN-IFRAME", file, line, show());
    }

    if (el.tagName === "meta" && attr(el, "http-equiv")?.toLowerCase() === "refresh") {
      const url = /url\s*=\s*['"]?([^'"]+)/i.exec(attr(el, "content") ?? "")?.[1];
      if (["external", "insecure"].includes(classifyUrl(url, allowed))) sink.add("HTML-META-REDIRECT", file, line, show());
    }

    for (const name of ["src", "href"]) {
      if (el.tagName !== "script" && /^http:\/\//i.test(attr(el, name) ?? "") && el.tagName !== "a") sink.add("NET-INSECURE", file, line, show());
    }
  }
}
