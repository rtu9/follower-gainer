import { readdirSync } from "node:fs";
import { extname, join } from "node:path";
import { spawnSync } from "node:child_process";

const roots = ["src", "test", "scripts"];
const files = [];

function collect(dir) {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) collect(path);
    else if (extname(entry.name) === ".js" || extname(entry.name) === ".mjs") files.push(path);
  }
}

for (const root of roots) {
  try {
    collect(root);
  } catch (error) {
    if (error && error.code !== "ENOENT") throw error;
  }
}

let failed = false;
for (const file of files.sort()) {
  const result = spawnSync(process.execPath, ["--check", file], { stdio: "inherit" });
  if (result.status !== 0) failed = true;
}

if (failed) process.exit(1);
console.log("Syntax check passed for " + files.length + " files.");
