/** One plain-English line per item beyond APIs, the same in every view. */
import type { ChangeItem } from "./changes.js";

const sentence = (text: string | null) => (text ? ` ${/[.!?]$/.test(text) ? text : `${text}.`}` : "");

export function itemLine(i: ChangeItem): string {
  const mark = i.breaking ? "BREAKING. " : "";
  switch (i.kind) {
    case "schema":
      return `${mark}Database: ${i.name}: ${i.detail ?? ""}`.trimEnd();
    case "type":
      return `${mark}Type: ${i.name}${i.file ? ` (${i.file})` : ""}: ${i.detail ?? ""}`.trimEnd();
    case "dependency":
      return `${mark}Dependency ${i.action ?? "changed"}: ${i.name}${i.version ? ` ${i.version}` : ""}.${sentence(i.why)}`;
    case "env": {
      const name = i.action === "renamed" && i.renamedFrom ? `${i.renamedFrom} → ${i.name}` : i.name;
      const values = i.action === "removed" ? "" : " changehop never carries values: ask the person for it.";
      return `${mark}Environment variable ${i.action ?? "changed"}: ${name}.${sentence(i.why)}${values}`;
    }
  }
}
