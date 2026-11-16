import { spawnSync } from "node:child_process";

type TerraformOutput = Record<string, { value: unknown }>;
function command(program: string, args: string[], options: { cwd?: string; env?: NodeJS.ProcessEnv; capture?: boolean } = {}): string {
  const result = spawnSync(program, args, {
    cwd: options.cwd, env: options.env || process.env,
    stdio: options.capture ? ["inherit", "pipe", "inherit"] : "inherit",
    encoding: "utf8", shell: false
  });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(program + " exited with code " + result.status);
  return options.capture ? (result.stdout || "").trim() : "";
}

function value(outputs: TerraformOutput, key: string): string {
  const result = outputs[key]?.value;
  return typeof result === "string" ? result : "";
}

function main(): void {
  if (process.argv.includes("--help")) {
    process.stdout.write("Usage: npm run deploy:azure\nRequires az login, terraform, func (for scheduler), and an Azure subscription allowed to create the resources.\n");
    return;
  }

  command("terraform", ["-chdir=infra", "init"]);
  // No -auto-approve: Terraform shows actual resource/cost changes before any application is created.
  command("terraform", ["-chdir=infra", "apply"]);
  const outputs = JSON.parse(command("terraform", ["-chdir=infra", "output", "-json"], { capture: true })) as TerraformOutput;
  const site = value(outputs, "static_web_app_name");
  const group = value(outputs, "resource_group_name");
  const functionApp = value(outputs, "function_app_name");
  if (!site || !group) throw new Error("Terraform outputs are missing static_web_app_name/resource_group_name");

  command("npm", ["install", "--prefix", "functions", "--no-audit", "--no-fund"]);
  command("npm", ["run", "validate"]);

  const deploymentToken = command("az", [
    "staticwebapp", "secrets", "list",
    "--name", site, "--resource-group", group, "--query", "properties.apiKey", "--output", "tsv"
  ], { capture: true });
  if (!deploymentToken) throw new Error("Azure Static Web Apps deployment token was unavailable");
  command("npx", ["swa", "deploy", "./out", "--env", "production"], {
    env: { ...process.env, SWA_CLI_DEPLOYMENT_TOKEN: deploymentToken }
  });
  if (functionApp) {
    // Publishes built TS output. Azure Core Tools uses the authenticated Azure CLI session.
    command("func", ["azure", "functionapp", "publish", functionApp], { cwd: "functions" });
  }
  process.stdout.write("Azure deployment commands completed. Verify the timer and run a protected dry-run request.\n");
}
try { main(); } catch (error) {
  process.stderr.write("Azure deployment failed: " + (error instanceof Error ? error.message : "unknown error") + "\n");
  process.exitCode = 1;
}
