/** Where the person is on the phone. */
import { routeOf } from "../address.js";

export type Place = { page: "home" } | { page: "change"; id: string; project: string } | { page: "next" | "job"; project: string } | { page: "receipt"; seq: number; project: string };

export function placeOf(hash: string): Place {
  const [path = "", text = ""] = hash.replace(/^#\/?/, "").split("?");
  const project = new URLSearchParams(text).get("project");
  if (!project) return { page: "home" };
  if (path === "next" || path === "job") return { page: path, project };
  const seq = path.match(/^receipts\/(\d+)$/)?.[1];
  if (seq) return { page: "receipt", seq: Number(seq), project };
  const change = routeOf(hash);
  return change.page === "change" ? { page: "change", id: change.id, project } : { page: "home" };
}

export const linkTo = (path: string, project: string) => `#/${path}?${new URLSearchParams({ project })}`;
