#!/usr/bin/env node
// Entry point. Plain JavaScript so the Node version check runs before
// anything that needs a newer Node (node:sqlite needs 22.13+).

if (process.platform === "win32") {
  process.stderr.write(
    "changehop does not support Windows. It runs agent hooks through sh, stops runs by process group and uses POSIX paths.\n" +
      "What to do next: use macOS or Linux. WSL may work, but it is untested.\n",
  );
  process.exit(1);
}

const [major, minor] = process.versions.node.split(".").map(Number);
if (major < 22 || (major === 22 && minor < 13)) {
  process.stderr.write(
    `changehop needs Node 22.13 or later, but this is Node ${process.versions.node}.\n` +
      "What to do next: install Node 22.13+ (for example `nvm install 22`), then run `changehop init` again " +
      "so the agent configs point at the new Node.\n",
  );
  process.exit(1);
}

// node:sqlite prints an "experimental feature" warning on every start.
// It is expected and would only confuse people, so hide that one warning.
const emitWarning = process.emitWarning;
process.emitWarning = function (warning, ...rest) {
  const message = typeof warning === "string" ? warning : warning?.message;
  if (typeof message === "string" && message.includes("SQLite is an experimental feature")) return;
  return emitWarning.call(process, warning, ...rest);
};

// The reader of the output has gone (`changehop log | head`). Finish the command
// quietly instead of stopping halfway with a stack trace. The MCP server has
// nobody left to serve then, so it ends.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (err) => {
    if (err?.code !== "EPIPE") throw err;
    if (process.argv[2] === "mcp") process.exit(0);
  });
}

let main;
try {
  ({ main } = await import("../dist/cli/main.js"));
} catch (err) {
  if (err?.code === "ERR_MODULE_NOT_FOUND" && String(err.message).includes("dist")) {
    process.stderr.write(
      "changehop has not been built yet.\nWhat to do next: run `npm install && npm run build` in the changehop folder.\n",
    );
    process.exit(1);
  }
  throw err;
}

const code = await main(process.argv.slice(2));
if (code !== 0) process.exitCode = code;
