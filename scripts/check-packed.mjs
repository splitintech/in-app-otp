import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const root = process.cwd();
const temp = mkdtempSync(join(tmpdir(), "standalone-package-"));

function run(command, args, cwd = root) {
  const result = spawnSync(command, args, { cwd, encoding: "utf8" });
  if (result.status !== 0) throw new Error(result.stdout + "\n" + result.stderr);
  return result.stdout;
}

try {
  const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
  const [pack] = JSON.parse(run("npm", ["pack", "--json", "--pack-destination", temp]));
  run("npm", ["install", "--ignore-scripts", "--no-audit", "--no-fund",
    ...(process.env.PACK_OFFLINE ? ["--offline"] : []), join(temp, pack.filename)], temp);
  const entries = Object.keys(pkg.exports).map((name) => pkg.name + (name === "." ? "" : name.slice(1)));
  run(process.execPath, ["--input-type=module", "-e", `for (const name of ${JSON.stringify(entries)}) await import(name)`], temp);
  run(process.execPath, ["-e", `for (const name of ${JSON.stringify(entries)}) require(name)`], temp);

  const esmImports = entries.map((name) => `import ${JSON.stringify(name)};`);
  const commonJsImports = entries.map((name, index) => `import entry${index} = require(${JSON.stringify(name)});`);
  writeFileSync(join(temp, "consumer.mts"), esmImports.join("\n"));
  writeFileSync(join(temp, "consumer.cts"), commonJsImports.join("\n"));
  run(join(root, "node_modules", ".bin", "tsc"), [
    "--noEmit", "--module", "NodeNext", "--target", "ES2022", "--strict", "--skipLibCheck",
    "--noUncheckedSideEffectImports", "consumer.mts", "consumer.cts",
  ], temp);
  console.log("Packed consumer verified: " + entries.length + " exports and declarations in ESM and CJS");
} finally {
  rmSync(temp, { recursive: true, force: true });
}
