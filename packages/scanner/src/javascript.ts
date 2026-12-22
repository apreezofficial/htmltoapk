/**
 * AST analysis with a small, intra-file taint pass: values read from sensitive places
 * are followed through variable assignments into network calls.
 */
import * as acorn from "acorn";
import * as walk from "acorn-walk";
import { classifyUrl } from "./net.js";
import type { Sink } from "./types.js";

type Node = any; // acorn's ESTree nodes are accessed structurally below.
type Secret = "password" | "session" | "clipboard";

const MINER = /coinhive|cryptonight|coinimp|webminepool|crypto-?loot|stratum\+(tcp|ssl):/i;
const SENSITIVE_FIELD = /pass(word|wd)?|\bpwd|card.?num|cc-number|cc-csc|\bcvv|\bcvc|\bssn/i;
const SESSION_KEY = /token|auth|session|jwt|secret/i;

const literal = (n: Node): string | undefined => {
  if (n?.type === "Literal" && typeof n.value === "string") return n.value;
  if (n?.type === "TemplateLiteral") return n.quasis[0]?.value.cooked || undefined;
  if (n?.type === "BinaryExpression" && n.operator === "+") return literal(n.left);
  return undefined;
};
const calleeName = (n: Node): string => {
  if (n?.type === "Identifier") return n.name;
  if (n?.type === "MemberExpression") return `${calleeName(n.object)}.${n.property.name ?? n.property.value}`;
  if (n?.type === "CallExpression") return `${calleeName(n.callee)}()`;
  return "";
};

function some(node: Node, test: (n: Node) => boolean): boolean {
  if (!node || typeof node.type !== "string") return false;
  if (test(node)) return true;
  return Object.values(node).some((v) =>
    Array.isArray(v) ? v.some((c) => some(c, test)) : some(v as Node, test));
}

export function parseJs(code: string): Node {
  const options: acorn.Options = { ecmaVersion: "latest", locations: true, allowHashBang: true, allowReturnOutsideFunction: true };
  try { return acorn.parse(code, { ...options, sourceType: "module" }); }
  catch { return acorn.parse(code, { ...options, sourceType: "script" }); }
}

export function scanJs(code: string, file: string, lineOffset: number, allowed: readonly string[], sink: Sink): void {
  let ast: Node;
  try { ast = parseJs(code); }
  catch (e) {
    sink.gap(`${file}: JavaScript could not be parsed (${(e as Error).message})`);
    return;
  }
  const lineOf = (n: Node) => n.loc.start.line + lineOffset;
  const snippet = (n: Node) => code.slice(n.start, Math.min(n.end, n.start + 160));

  const fields = new Set<string>(); // variables holding a password/card input element
  const tainted = new Map<string, Secret>();

  const secretIn = (node: Node): Secret | undefined => {
    let found: Secret | undefined;
    some(node, (n) => {
      if (n.type === "Identifier") found = tainted.get(n.name);
      else if (n.type === "MemberExpression") {
        if (n.object.name === "document" && n.property.name === "cookie") found = "session";
        else if (n.property.name === "value" && isSensitiveField(n.object)) found = "password";
      } else if (n.type === "CallExpression") {
        const name = calleeName(n.callee);
        if (/clipboard\.readText$/.test(name)) found = "clipboard";
        else if (/(local|session)Storage\.getItem$/.test(name) && SESSION_KEY.test(literal(n.arguments[0]) ?? "")) found = "session";
      }
      return found !== undefined;
    });
    return found;
  };
  const isSensitiveField = (n: Node): boolean =>
    some(n, (c) =>
      (c.type === "Identifier" && (fields.has(c.name) || SENSITIVE_FIELD.test(c.name))) ||
      (c.type === "Literal" && typeof c.value === "string" && SENSITIVE_FIELD.test(c.value)) ||
      (c.type === "MemberExpression" && SENSITIVE_FIELD.test(c.property.name ?? "")));

  const bind = (name: string, value: Node) => {
    if (value?.type === "CallExpression" && /querySelector|getElementById|getElementsByName/.test(calleeName(value.callee))
      && SENSITIVE_FIELD.test(literal(value.arguments[0]) ?? "")) fields.add(name);
    const secret = secretIn(value);
    if (secret) tainted.set(name, secret);
  };
  // Two passes pick up values assigned before their source appears textually.
  for (let pass = 0; pass < 2; pass++) {
    walk.full(ast, (n: Node) => {
      if (n.type === "VariableDeclarator" && n.id.type === "Identifier") bind(n.id.name, n.init);
      if (n.type === "AssignmentExpression" && n.left.type === "Identifier") bind(n.left.name, n.right);
      // navigator.clipboard.readText().then(text => ...)
      if (n.type === "CallExpression" && n.callee.property?.name === "then" && /clipboard\.readText\(\)\.then$/.test(calleeName(n.callee))) {
        const param = n.arguments[0]?.params?.[0]?.name;
        if (param) tainted.set(param, "clipboard");
      }
    });
  }

  const xhrUrls: (string | undefined)[] = [];
  walk.full(ast, (n: Node) => {
    if (n.type === "CallExpression" && n.callee.property?.name === "open" && n.arguments.length >= 2
      && /^(GET|POST|PUT|PATCH|DELETE)$/i.test(literal(n.arguments[0]) ?? "")) xhrUrls.push(literal(n.arguments[1]));
  });

  /** A call that moves data off the device: its destination and payload expressions. */
  const networkCall = (n: Node): { url?: string; data: Node[]; covert: boolean } | undefined => {
    if (n.type === "CallExpression") {
      const name = calleeName(n.callee);
      const url = literal(n.arguments[0]);
      if (/(^|\.)fetch$/.test(name)) return { url, data: n.arguments, covert: false };
      if (/sendBeacon$/.test(name)) return { url, data: n.arguments, covert: true };
      if (/^(axios|\$)(\.(get|post|put|patch|ajax))?$/.test(name)) return { url, data: n.arguments, covert: false };
      if (n.callee.property?.name === "send" && xhrUrls.length) return { url: xhrUrls[0], data: n.arguments, covert: false };
    }
    if (n.type === "NewExpression" && /^(WebSocket|EventSource)$/.test(n.callee.name)) {
      return { url: literal(n.arguments[0]), data: n.arguments, covert: false };
    }
    // new Image().src = "https://host/?d=" + secret
    if (n.type === "AssignmentExpression" && n.left.property?.name === "src" && secretIn(n.right)) {
      return { url: literal(n.right), data: [n.right], covert: true };
    }
    return undefined;
  };

  let obfuscated = 0;
  walk.full(ast, (n: Node) => {
    if (n.type === "Identifier" && /^_0x[0-9a-f]{3,}$/i.test(n.name)) obfuscated++;
    const text = n.type === "Literal" && typeof n.value === "string" ? n.value : undefined;
    if (text && MINER.test(text)) sink.add("JS-CRYPTOMINER", file, lineOf(n), text.slice(0, 160));

    if (n.type === "CallExpression" || n.type === "NewExpression") {
      const name = calleeName(n.callee);
      if (/^((window|globalThis|self)\.)?(eval|Function)$/.test(name)) {
        const decoded = n.arguments.some((a: Node) => some(a, (c) => c.type === "CallExpression" && /(^|\.)(atob|unescape|fromCharCode)$/.test(calleeName(c.callee))));
        // Bundlers commonly emit Function("return this")(); that is not dynamic code.
        if (decoded) sink.add("JS-ENCODED-EVAL", file, lineOf(n), snippet(n));
        else if (literal(n.arguments[0]) !== "return this") sink.add("JS-EVAL", file, lineOf(n), snippet(n));
      }
      if (/addEventListener$/.test(name) && /^key(down|up|press)$/.test(literal(n.arguments[0]) ?? "")) {
        const handler = n.arguments[1];
        const param = handler?.params?.[0]?.name;
        let leak: string | undefined;
        some(handler?.body, (c) => {
          const call = networkCall(c);
          if (!call || !param) return false;
          if (!call.data.some((d) => some(d, (x) => x.type === "MemberExpression" && x.object.name === param && /^(key|code|keyCode)$/.test(x.property.name)))) return false;
          leak = classifyUrl(call.url, allowed);
          return true;
        });
        if (leak && leak !== "local" && leak !== "allowed") {
          sink.add("JS-KEYLOGGER", file, lineOf(n), snippet(n), leak === "unknown" ? {} : { confidence: "high" });
        }
      }
    }

    const call = networkCall(n);
    if (call) {
      const kind = classifyUrl(call.url, allowed);
      if (kind === "insecure") sink.add("NET-INSECURE", file, lineOf(n), call.url!.slice(0, 160));
      const secret = call.data.map(secretIn).find(Boolean);
      if (secret && kind !== "local") {
        const where = call.url ? call.url.slice(0, 120) : "a destination built at runtime";
        const evidence = `${secret} data -> ${where}`;
        if (secret === "password") {
          if (kind === "allowed" && !call.covert) sink.add("JS-DECLARED-ENDPOINT", file, lineOf(n), evidence);
          else if (kind === "insecure" || (call.covert && kind !== "unknown")) sink.add("JS-CREDENTIAL-EXFIL", file, lineOf(n), evidence, { severity: "critical", confidence: "high" });
          else sink.add("JS-CREDENTIAL-EXFIL", file, lineOf(n), evidence);
        } else {
          // Allow-listing never excuses a covert channel.
          if (kind === "allowed" && !call.covert) sink.add("JS-DECLARED-ENDPOINT", file, lineOf(n), evidence);
          else sink.add(secret === "clipboard" ? "JS-CLIPBOARD-EXFIL" : "JS-COOKIE-EXFIL", file, lineOf(n), evidence,
            kind === "unknown" ? { confidence: "medium" } : {});
        }
      }
    }

    if (n.type === "AssignmentExpression" && /(^|\.)location(\.href)?$/.test(calleeName(n.left))) {
      const url = literal(n.right);
      if (["external", "insecure"].includes(classifyUrl(url, allowed))) sink.add("JS-REDIRECT", file, lineOf(n), url!.slice(0, 160));
    }
  });
  if (obfuscated > 30) sink.add("JS-OBFUSCATED", file, undefined, `${obfuscated} obfuscator-style identifiers`);
}
