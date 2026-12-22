#!/usr/bin/env node
// Create a fresh copy of the demo app as its own git repo and run `bridge init` in it.
// Usage: npm run demo -- <target-folder>
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, readdirSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const target = process.argv[2];
if (!target) {
  console.error("Missing target folder.\nWhat to do next: run `npm run demo -- ~/bridge-demo` (any empty or new folder).");
  process.exit(1);
}
const dir = resolve(target);
if (existsSync(dir) && readdirSync(dir).length > 0) {
  console.error(`${dir} already exists and is not empty. bridge will not touch it.\nWhat to do next: pick a new folder name, or empty that folder yourself.`);
  process.exit(1);
}

const template = fileURLToPath(new URL("../demo/", import.meta.url));
cpSync(template, dir, { recursive: true });

const git = (...args) => execFileSync("git", args, { cwd: dir, stdio: ["ignore", "pipe", "pipe"] });
git("init", "-q", "-b", "main");
git("add", "-A");
// A fixed identity for the demo's first commit, so it works even when git has no user configured.
git("-c", "user.name=bridge demo", "-c", "user.email=demo@bridge.invalid", "commit", "-q", "-m", "Demo app");

const bin = fileURLToPath(new URL("../bin/bridge.js", import.meta.url));
execFileSync(process.execPath, [bin, "init"], { cwd: dir, stdio: "inherit" });
console.log(`\nDemo app ready in ${dir}\nRun the app: cd "${dir}" && npm start, then open http://localhost:3000`);
