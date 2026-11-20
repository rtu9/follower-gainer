import { readdirSync } from "node:fs";
import { extname, join } from "node:path";

const roots = ["src", "test", "scripts"];
const sourceFiles: string[] = [];
const forbidden: string[] = [];

function collect(dir: string): void {
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) collect(path);
    else {
      const extension = extname(entry.name);
      if ([".js", ".jsx", ".mjs", ".cjs"].includes(extension)) forbidden.push(path);
      if ([".ts", ".tsx"].includes(extension)) sourceFiles.push(path);
    }
  }
}
for (const root of roots) collect(root);
if (forbidden.length > 0 || sourceFiles.length === 0) {
  console.error("First-party TypeScript-only check failed", { forbidden, tsSourceCount: sourceFiles.length });
  process.exitCode = 1;
} else {
  console.log("TypeScript source-language check passed for " + sourceFiles.length + " files.");
}
