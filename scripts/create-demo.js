#!/usr/bin/env node
// Create a fresh copy of the demo app as its own git repo, install its
// dependencies and run `changehop init` in it.
// Usage: npm run demo -- <target-folder> [--skip-install]
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const args = process.argv.slice(2);
const skipInstall = args.includes("--skip-install");
const target = args.find((a) => !a.startsWith("--"));

if (!target) {
  console.error("Missing target folder.\nWhat to do next: run `npm run demo -- ~/changehop-demo` (any empty or new folder).");
  process.exit(1);
}
const dir = resolve(target);
if (existsSync(dir) && readdirSync(dir).length > 0) {
  console.error(`${dir} already exists and is not empty. changehop will not touch it.\nWhat to do next: pick a new folder name, or empty that folder yourself.`);
  process.exit(1);
}

const template = fileURLToPath(new URL("../demo/", import.meta.url));
cpSync(template, dir, { recursive: true, filter: (src) => !src.includes("node_modules") && !src.endsWith(".DS_Store") });

const git = (...a) => execFileSync("git", a, { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
git("init", "-q", "-b", "main");
git("add", "-A");
// A fixed identity for the demo's first commit, so it works even when git has no user configured.
git("-c", "user.name=changehop demo", "-c", "user.email=demo@changehop.invalid", "commit", "-q", "-m", "Demo app");

if (skipInstall) {
  console.log("Skipped `npm install` (--skip-install).");
} else {
  console.log("Installing the demo's dependencies (express)...");
  try {
    execFileSync("npm", ["install", "--no-audit", "--no-fund"], { cwd: dir, stdio: "inherit" });
  } catch {
    console.error(`npm install failed in ${dir}.\nWhat to do next: check your network, then run \`npm install\` in that folder yourself. changehop itself is not affected.`);
  }
}

const bin = fileURLToPath(new URL("../bin/changehop.js", import.meta.url));
console.log("");
// --yes: no questions, and every agent set up. The demo is for trying them together.
execFileSync(process.execPath, [bin, "init", "--yes"], { cwd: dir, stdio: "inherit" });
console.log(`\nDemo app ready in ${dir}\nRun the app: cd "${dir}" && npm start, then open http://localhost:3000`);
