/** Where the person is, kept in the address, so that Back and reload work and nothing is stored. */
export type Route =
  | { page: "home"; project: string | null }
  | { page: "changes"; show: "waiting" | "history"; project: string | null }
  | { page: "change"; id: string; project: string | null };

export function addressOf(route: Route): string {
  const query = new URLSearchParams();
  if (route.page === "changes" && route.show === "history") query.set("show", "history");
  if (route.project) query.set("project", route.project);
  const path = route.page === "home" ? "" : route.page === "changes" ? "changes" : `changes/${route.id}`;
  const text = query.toString();
  return `#/${path}${text ? `?${text}` : ""}`;
}

export function routeOf(hash: string): Route {
  const [path = "", text = ""] = hash.replace(/^#\/?/, "").split("?");
  const query = new URLSearchParams(text);
  const project = query.get("project");
  if (path === "changes") return { page: "changes", show: query.get("show") === "history" ? "history" : "waiting", project };
  const id = path.match(/^changes\/(c\d+)$/)?.[1];
  return id ? { page: "change", id, project } : { page: "home", project };
}
