// Phase 25: a job on another computer. `ssh` is a stand-in that runs what it is given in another home folder
// on this computer; git uses it, too. The changehop there is a stand-in as well: it writes down what it is asked.
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CHANGEHOP_VERSION } from "../src/core/version.js";
import { git, tempDir, writeFile } from "./helpers.js";
import { changehop, PRICE, shop } from "./jobshop.js";

function mini(version = CHANGEHOP_VERSION) {
  const s = shop({ ".gitignore": "notes/\n" });
  const far = tempDir();
  for (const d of ["bin", "home"]) mkdirSync(join(far, d));
  const program = (dir: string, name: string, text: string) => (writeFileSync(join(dir, name), text), chmodSync(join(dir, name), 0o755));
  program(join(far, "bin"), "changehop", `#!/bin/sh\nif [ "$1" = --version ]; then echo ${version}; exit; fi\nprintf '%s|' "$@" >> ${far}/asked.txt; pwd >> ${far}/asked.txt\nif [ "$1" = job ] && [ "$3" = --step ]; then cat price.js > made.txt 2>/dev/null; echo x > x.js; git add x.js; git -c user.name=t -c user.email=t@x.invalid commit -qm done; git branch changehop/job1; fi\n`);
  program(join(far, "bin"), "claude", "#!/bin/sh\n");
  program(join(far, "bin"), "agy", "#!/bin/sh\n");
  // As the real one: options, the computer, then one text for the shell there.
  program(join(s.env.HOME!, "..", "bin"), "ssh", `#!/bin/sh\nwhile [ "\${1#-}" != "$1" ]; do case "$1" in -o|-p) shift 2;; *) shift;; esac; done\n[ "$1" = mini ] || { echo "ssh: Could not resolve hostname $1" >&2; exit 255; }\nshift\ncd ${far}/home && HOME=${far}/home SHELL=/bin/sh PATH="${far}/bin:${process.env.PATH}" exec sh -c "$*"\n`);
  const asked = () => (existsSync(join(far, "asked.txt")) ? readFileSync(join(far, "asked.txt"), "utf8") : "");
  const folder = join(far, "home", "jobs", "shop");
  const job = (more: string[], answers: string[] = ["y"], on = "mini:jobs/shop") => changehop(s, ["job", ...more, "--on", on], answers, { env: { GIT_SSH_COMMAND: "ssh" } });
  return { s, far, folder, asked, job };
}
const STEP = ["Show it's price", "--step", "claude-code: Write price.js", "--step", "antigravity in web: Show it", "--minutes", "30"];

describe("a job on another computer", () => {
  it("sends the code after a yes, starts the same job there, and brings the branch back without merging", async () => {
    const m = mini();
    writeFile(join(m.s.repo, "price.js"), PRICE);
    for (const f of [".env", "notes/private.txt"]) writeFile(join(m.s.repo, f), "KEY=secret\n");
    expect((await m.job(STEP, ["n"])).out).toMatch(/runs on mini[\s\S]*git history[\s\S]*Nothing was sent/);
    expect(existsSync(m.folder)).toBe(false);

    const r = await m.job(STEP);
    expect(r.code, r.out).toBe(0);
    expect(readFileSync(join(m.folder, "price.js"), "utf8")).toBe(PRICE);
    expect([existsSync(join(m.folder, ".env")), existsSync(join(m.folder, "notes"))]).toEqual([false, false]);
    const lines = m.asked().trim().split("\n");
    expect(lines).toEqual([
      `init|--agents|claude-code,antigravity|${m.folder}`,
      `commands|set|test|npm test --silent|--timeout|60|${m.folder}`,
      `job|Show it's price|--step|claude-code: Write price.js|--step|antigravity in web: Show it|--minutes|30|${m.folder}`,
    ]);
    expect(r.out).toMatch(/To open Claude Code there[\s\S]*tmux[\s\S]*changehop job --on mini fetch/);

    const before = git(m.s.repo, "rev-parse", "main");
    // The folder is remembered.
    expect((await m.job(["fetch"], [], "mini")).out).toMatch(/here as changehop\/mini-job1\. Nothing was merged/);
    expect(git(m.s.repo, "show", "changehop/mini-job1:x.js")).toBe("x");
    expect(git(m.s.repo, "rev-parse", "main")).toBe(before);
    expect((await m.job(["fetch", "7"], [], "mini")).out).toMatch(/no branch of a job 7/);

    await m.job(["continue"], [], "mini");
    expect(m.asked().trim().split("\n").at(-1)).toBe(`job|continue|${m.folder}`);

    // Again: the folder is changehop's own, so what is in it is replaced.
    writeFile(join(m.s.repo, "price.js"), `${PRICE}// new\n`);
    expect((await m.job(STEP, ["y"], "mini")).out).toMatch(/code in that folder is replaced/);
    expect(readFileSync(join(m.folder, "price.js"), "utf8")).toMatch(/new/);
  });

  it("says what is missing there and installs nothing", async () => {
    const m = mini("0.1.0");
    const r = await m.job(STEP);
    expect(r.code).toBe(1);
    expect(r.out).toMatch(new RegExp(`mini lacks: changehop ${CHANGEHOP_VERSION}.*it has 0\\.1\\.0`));
    expect(existsSync(m.folder)).toBe(false);
    expect(m.asked()).toBe("");
  });

  it("leaves a folder alone that it did not make, and asks for packages the project needs", async () => {
    const m = mini();
    writeFile(join(m.folder, "mine.txt"), "mine\n");
    expect((await m.job(STEP)).out).toMatch(/there already, and changehop did not make it/);
    expect(readFileSync(join(m.folder, "mine.txt"), "utf8")).toBe("mine\n");
    writeFile(join(m.s.repo, "package.json"), '{"type":"module","scripts":{"test":"node --test"},"dependencies":{"left-pad":"1.0.0"}}\n');
    const r = await m.job(STEP, ["y"], "mini:jobs/other");
    expect(r.out).toMatch(/packages are not installed[\s\S]*ssh -t mini 'cd jobs\/other && npm install'/);
    expect(m.asked()).toBe("");
  });

  it.each([["-oProxyCommand=x"], ["a b"], ["mini:../x"], ["mini:-x"], [""]])("does not take %j for a computer", async (on) => {
    const m = mini();
    const r = await changehop(m.s, ["job", `--on=${on}`], []);
    expect([r.code, r.out]).toEqual([1, expect.stringMatching(/is not a (computer|folder) changehop can/)]);
  });

  it("says so when it cannot be reached, and an agent cannot start one", async () => {
    const m = mini();
    expect((await m.job(STEP, ["y"], "nowhere")).out).toMatch(/could not look at nowhere: ssh: Could not resolve/);
    expect((await changehop(m.s, ["job", ...STEP, "--on", "mini"], ["y"], { env: { CLAUDECODE: "1" } })).out).toMatch(/Only a person/);
  });
});
