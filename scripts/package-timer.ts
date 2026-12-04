import { cpSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";

const output = "dist/azure-timer";
rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
for (const file of ["host.json", "package-lock.json"]) {
  cpSync(file, output + "/" + file);
}
const manifest = JSON.parse(readFileSync("package.json", "utf8"));
writeFileSync(output + "/package.json", JSON.stringify({
  name: manifest.name, version: manifest.version, private: true, type: manifest.type,
  main: manifest.main, engines: { node: "22.x" }, dependencies: manifest.dependencies,
}, null, 2) + "\n");
cpSync("dist/timer-build", output + "/dist/timer-build", { recursive: true });
const install = spawnSync("npm", ["ci", "--omit=dev", "--ignore-scripts", "--no-audit", "--no-fund"], {
  cwd: output, stdio: "inherit",
});
if (install.status !== 0) throw new Error("timer_packaging_dependency_install_failed");
