/**
 * Putting the phone's page on the person's own private network with their
 * Tailscale (Phase 26). changehop installs nothing, signs in nowhere, and
 * uses only `status` and `serve`. Read in the docs on 2026-12-26: `serve`
 * reaches only devices of the tailnet, `--bg` stays after a restart, and
 * Funnel, which is public, works only on the ports 443, 8443 and 10000.
 */
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { BridgeError } from "../core/errors.js";

type Env = Readonly<Record<string, string | undefined>>;

export const HTTPS_PORT = 7443;
/** The Mac app brings the command line with it. */
const IN_THE_APP = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

function run(env: Env, args: string[], timeout = 15_000): { status: number | null; out: string; err: string; missing: boolean } {
  const go = (program: string, more: Env = {}) => spawnSync(program, args, { env: { ...env, ...more }, encoding: "utf8", timeout, stdio: ["ignore", "pipe", "pipe"] });
  let r = go("tailscale");
  // Without this variable the app opens its window instead of answering.
  if ((r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" && process.platform === "darwin" && !env.CHANGEHOP_NO_APPS && existsSync(IN_THE_APP)) r = go(IN_THE_APP, { TAILSCALE_BE_CLI: "1" });
  return { status: r.status, out: r.stdout ?? "", err: r.stderr ?? "", missing: (r.error as NodeJS.ErrnoException | undefined)?.code === "ENOENT" };
}

const json = (text: string): Record<string, any> => {
  try {
    const v = JSON.parse(text) as unknown;
    return typeof v === "object" && v !== null ? (v as Record<string, any>) : {};
  } catch {
    return {};
  }
};

/** This computer's name on the person's network. Throws with what is missing. */
export function tailnetName(env: Env): string {
  const r = run(env, ["status", "--json"]);
  if (r.missing) throw new BridgeError("Tailscale is not on this computer.", "Install it from https://tailscale.com/download here and on your phone, sign in to the same account on both, then run this again. If you have another private network, see `--address` in docs/REFERENCE.md.");
  const s = json(r.out);
  if (s.BackendState !== "Running") throw new BridgeError(`Tailscale is not connected${typeof s.BackendState === "string" ? ` (${s.BackendState})` : ""}.`, "Open Tailscale, sign in and connect, then run this again.");
  const name = typeof s.Self?.DNSName === "string" ? s.Self.DNSName.replace(/\.$/, "").toLowerCase() : "";
  if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(name)) throw new BridgeError("Tailscale gives this computer no name.", "Turn on MagicDNS at https://login.tailscale.com/admin/dns, then run this again.");
  return name;
}

/** What Tailscale serves on our port now, and whether anybody on the internet can reach it. */
function served(env: Env, name: string): { to: string | null; isPublic: boolean } {
  const s = json(run(env, ["serve", "status", "--json"]).out);
  const at = `${name}:${HTTPS_PORT}`;
  return { to: (s.Web?.[at]?.Handlers?.["/"]?.Proxy as string | undefined) ?? (s.TCP?.[HTTPS_PORT] ? "something else" : null), isPublic: s.AllowFunnel?.[at] === true };
}

/** Let the person's own devices reach this local port. */
export function serve(env: Env, name: string, port: number): void {
  const target = `http://127.0.0.1:${port}`;
  const before = served(env, name);
  if (before.isPublic) throw PUBLIC;
  if (before.to !== null && !/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(before.to)) throw new BridgeError(`Tailscale already serves something else on port ${HTTPS_PORT} of this computer.`, `See \`tailscale serve status\`. changehop needs that port.`);
  if (before.to?.replace(/\/$/, "") !== target) {
    const r = run(env, ["serve", "--bg", `--https=${HTTPS_PORT}`, target], 60_000);
    // It prints an address where the person turns https on, and waits.
    const link = `${r.out}\n${r.err}`.match(/https:\/\/login\.tailscale\.com\/\S+/)?.[0];
    if (served(env, name).to?.replace(/\/$/, "") !== target) {
      throw new BridgeError(`Tailscale did not open the page to your network${link ? "" : `: ${(r.err || r.out).trim().split("\n")[0] || "it said nothing"}`}.`, link ? `Turn on HTTPS for your network once: open ${link}, then run this again.` : "Turn on HTTPS certificates at https://login.tailscale.com/admin/dns, then run this again.");
    }
  }
  if (served(env, name).isPublic) {
    unserve(env);
    throw PUBLIC;
  }
}

const PUBLIC = new BridgeError(`Tailscale says port ${HTTPS_PORT} of this computer is open to the whole internet (Funnel), so changehop does not use it.`, `Turn that off with \`tailscale funnel --https=${HTTPS_PORT} off\`, then run this again.`);

export function unserve(env: Env): boolean {
  return run(env, ["serve", `--https=${HTTPS_PORT}`, "off"]).status === 0;
}
