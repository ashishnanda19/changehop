/** Which file an import means, in a commit nobody checked out. Null when it is not a file of the project. */
import { dirname, join, normalize } from "node:path/posix";
import type { Tree } from "./repo.js";

const ENDINGS = [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs", ".d.ts", ".json", ".vue", ".svelte"];
/** TypeScript names the file that will be built: "./money.js" for money.ts. */
const BUILT: Record<string, string[]> = { ".js": [".ts", ".tsx", ".d.ts"], ".jsx": [".tsx"], ".mjs": [".mts"], ".cjs": [".cts"] };

/** The file a path means: as it is, with an ending, or the index of a folder. */
function fileAt(tree: Tree, path: string): string | null {
  const p = normalize(path);
  if (p.startsWith("..")) return null;
  if (tree.has(p)) return p;
  const ending = p.match(/\.[cm]?jsx?$/)?.[0];
  for (const e of BUILT[ending ?? ""] ?? []) if (tree.has(p.slice(0, -ending!.length) + e)) return p.slice(0, -ending!.length) + e;
  for (const e of ENDINGS) if (tree.has(p + e)) return p + e;
  for (const e of ENDINGS) if (tree.has(join(p, `index${e}`))) return join(p, `index${e}`);
  return null;
}

/** JSON as tsconfig files have it: with comments and commas at the end. */
function looseJson(text: string | null): Record<string, unknown> | null {
  if (text === null) return null;
  try {
    return JSON.parse(text.replace(/("(?:\\.|[^"\\])*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (_, s: string | undefined) => s ?? "").replace(/,(\s*[}\]])/g, "$1")) as Record<string, unknown>;
  } catch {
    return null;
  }
}

interface Paths {
  folder: string;
  baseUrl: string | null;
  paths: Record<string, string[]>;
}

export interface Resolved {
  /** The file, when it is there. */
  file: string | null;
  /** What it stands for when it is not there: only a path that must be in the project counts as missing. */
  local: boolean;
}

export class Resolver {
  private configs = new Map<string, Paths | null>();
  private packages: Map<string, string> | null = null;
  private unsure = false;
  private known = new Map<string, Map<string, Resolved>>();
  private folders = new Map<string, Map<string, Resolved>>();
  private manifests = new Map<string, Set<string> | null>();

  constructor(private tree: Tree) {}

  js(from: string, source: string): Resolved {
    let near = this.known.get(from);
    if (!near) {
      // Files of one folder see the same.
      const folder = dirname(from);
      this.known.set(from, (near = this.folders.get(folder) ?? new Map()));
      this.folders.set(folder, near);
    }
    let r = near.get(source);
    if (!r) near.set(source, (r = this.find(from, source)));
    return r;
  }

  private find(from: string, source: string): Resolved {
    const plain = source.replace(/[?#].*$/, "");
    if (/^\.{1,2}(\/|$)/.test(plain)) return { file: fileAt(this.tree, join(dirname(from), plain)), local: true };
    const config = this.config(dirname(from));
    let ours = false;
    if (config) {
      for (const [pattern, targets] of Object.entries(config.paths)) {
        const [head = "", tail] = pattern.split("*");
        if (tail === undefined ? plain !== pattern : !plain.startsWith(head) || !plain.endsWith(tail)) continue;
        const rest = tail === undefined ? "" : plain.slice(head.length, plain.length - tail.length);
        for (const t of targets) {
          const file = fileAt(this.tree, join(config.folder, config.baseUrl ?? ".", t.replace("*", rest)));
          if (file) return { file, local: true };
        }
        ours ||= pattern !== "*";
      }
      if (config.baseUrl !== null) {
        const file = fileAt(this.tree, join(config.folder, config.baseUrl, plain));
        if (file) return { file, local: true };
      }
    }
    // Nuxt and others write this path into a tsconfig that is not in git: `~/lib/x` from the top of the app.
    if (/^[~@]\//.test(plain)) {
      for (let d = dirname(from); ; d = dirname(d)) {
        if (this.tree.has(join(d, "package.json"))) for (const top of [d, join(d, "app"), join(d, "src")]) {
          const file = fileAt(this.tree, join(top, plain.slice(2)));
          if (file) return { file, local: true };
        }
        if (d === ".") break;
      }
    }
    if (ours) return { file: null, local: true };
    const name = packageName(plain);
    const folder = this.own().get(name);
    if (folder === undefined) return { file: null, local: false };
    const manifest = looseJson(this.tree.text(join(folder, "package.json"))) ?? {};
    const inner = plain.slice(name.length + 1);
    if (inner) return { file: fileAt(this.tree, join(folder, inner)) ?? fileAt(this.tree, join(folder, "src", inner)), local: false };
    for (const key of ["source", "types", "module", "main"]) {
      const at = manifest[key];
      if (typeof at !== "string") continue;
      const file = fileAt(this.tree, join(folder, at)) ?? fileAt(this.tree, join(folder, at.replace(/^\.?\/?(dist|build|lib|out)\//, "src/").replace(/(\.d)?\.[cm]?[jt]s$/, "")));
      if (file) return { file, local: false };
    }
    return { file: fileAt(this.tree, join(folder, "src")) ?? fileAt(this.tree, folder), local: false };
  }

  /** Is this package named in a package.json above the file? Null when there is none to ask. */
  listed(from: string, source: string): boolean | null {
    // With a package.json that has a conflict in it, nobody knows yet what it will list.
    this.own();
    if (this.unsure) return null;
    const name = packageName(source);
    let any = false;
    for (let d = dirname(from); ; d = dirname(d)) {
      const m = this.manifest(d);
      if (m) {
        any = true;
        if (m.has(name) || m.has(`@types/${name}`)) return true;
      }
      if (d === ".") return any ? false : null;
    }
  }

  private manifest(folder: string): Set<string> | null {
    if (!this.manifests.has(folder)) {
      const json = looseJson(this.tree.text(join(folder, "package.json")));
      const names = json && ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"].flatMap((k) => Object.keys((json[k] as object | undefined) ?? {}));
      this.manifests.set(folder, names ? new Set([...names, String(json!.name ?? "")]) : null);
    }
    return this.manifests.get(folder)!;
  }

  /** The project's own packages, by name. */
  private own(): Map<string, string> {
    if (!this.packages) {
      this.packages = new Map();
      const files = [...this.tree.files.keys()].filter((f) => f === "package.json" || (f.endsWith("/package.json") && !f.includes("node_modules/")));
      this.tree.load(files);
      for (const f of files) {
        const json = looseJson(this.tree.text(f));
        if (!json) this.unsure = true;
        const name = json?.name;
        if (typeof name === "string" && !this.packages.has(name)) this.packages.set(name, dirname(f));
      }
    }
    return this.packages;
  }

  private config(folder: string): Paths | null {
    if (!this.configs.has(folder)) this.configs.set(folder, this.readConfig(folder));
    return this.configs.get(folder)!;
  }

  private readConfig(folder: string): Paths | null {
    for (const name of ["tsconfig.json", "jsconfig.json"]) {
      const file = join(folder, name);
      if (this.tree.has(file)) {
        const found = this.pathsIn(file, 0);
        if (found) return found;
      }
    }
    return folder === "." ? null : this.config(dirname(folder));
  }

  private pathsIn(file: string, depth: number): Paths | null {
    const json = looseJson(this.tree.text(file));
    const o = json?.compilerOptions as { baseUrl?: string; paths?: Record<string, string[]> } | undefined;
    if (o?.paths || o?.baseUrl) return { folder: dirname(file), baseUrl: o.baseUrl ?? null, paths: o.paths ?? {} };
    if (depth > 4) return null;
    const above = [json?.extends ?? []].flat().filter((e): e is string => typeof e === "string" && e.startsWith("."));
    const parts = [...above, ...((json?.references as Array<{ path?: string }> | undefined) ?? []).map((r) => r.path ?? "").filter(Boolean)];
    for (const p of parts) {
      const at = join(dirname(file), p);
      const target = [at, `${at}.json`, join(at, "tsconfig.json")].find((x) => this.tree.has(x));
      const found = target ? this.pathsIn(target, depth + 1) : null;
      if (found) return found;
    }
    return null;
  }

  /** A Python module: from the importing file's folder (`.x`), or from any folder that can be a root. */
  python(from: string, module: string): { file: string | null; folder: string | null } {
    const dots = module.match(/^\.+/)?.[0].length ?? 0;
    const parts = module.slice(dots).split(".").filter(Boolean);
    const look = (base: string) => {
      const p = join(base, ...parts);
      if (parts.length && this.tree.has(`${p}.py`)) return { file: `${p}.py`, folder: null };
      const init = join(p, "__init__.py");
      if (this.tree.has(init)) return { file: init, folder: p };
      return null;
    };
    if (dots) {
      let base = dirname(from);
      for (let i = 1; i < dots; i++) base = dirname(base);
      return look(base) ?? { file: null, folder: join(base, ...parts) };
    }
    for (let d = dirname(from); ; d = dirname(d)) {
      const hit = look(d) ?? look(join(d, "src"));
      if (hit) return hit;
      if (d === ".") return { file: null, folder: null };
    }
  }
}

export function packageName(source: string): string {
  return source.split("/").slice(0, source.startsWith("@") ? 2 : 1).join("/");
}
