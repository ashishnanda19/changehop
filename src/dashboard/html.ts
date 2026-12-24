import { cleanText } from "../core/plaintext.js";

/** A tiny escaping template: values are escaped unless they are already Html. */
const RAW = Symbol("html");

export interface Html {
  readonly [RAW]: string;
}

export function raw(s: string): Html {
  return { [RAW]: s };
}

export function esc(s: string): string {
  return cleanText(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function isHtml(v: unknown): v is Html {
  return typeof v === "object" && v !== null && RAW in v;
}

function part(v: unknown): string {
  if (v === null || v === undefined || v === false || v === true) return "";
  if (Array.isArray(v)) return v.map(part).join("");
  if (isHtml(v)) return v[RAW];
  return esc(String(v));
}

export function html(strings: TemplateStringsArray, ...values: unknown[]): Html {
  let out = strings[0]!;
  values.forEach((v, i) => {
    out += part(v) + strings[i + 1]!;
  });
  return raw(out);
}

export function toString(h: Html): string {
  return h[RAW];
}
