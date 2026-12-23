#!/usr/bin/env node
// bridge is changehop's old name. Agent configs written by `bridge init` start
// this file; it runs changehop. `changehop init` rewrites those configs.
await import("./changehop.js");
