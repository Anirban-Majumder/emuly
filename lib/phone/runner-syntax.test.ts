import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync } from "node:fs";
import { join } from "node:path";

// runner.mjs is never imported by a test (it starts servers at load), and tsc does not parse it.
// A syntax error there ships a runner that crashes at start, so every runner file is checked here.
test("every runner file parses", () => {
  const dir = join(process.cwd(), "phone", "runner");
  const files = readdirSync(dir).filter(name => name.endsWith(".mjs"));
  assert.ok(files.includes("runner.mjs"));
  // One process compiles every file as a module, without running it. One `node --check` per file took 10 times longer.
  const errors = execFileSync(process.execPath, ["--experimental-vm-modules", "--no-warnings", "--input-type=module", "--eval", `
    import { readFileSync } from "node:fs";
    import { SourceTextModule } from "node:vm";
    const errors = [];
    for (const file of process.argv.slice(1)) {
      try { new SourceTextModule(readFileSync(file, "utf8"), { identifier: file }); }
      catch (error) { errors.push(file + ": " + error.message); }
    }
    process.stdout.write(JSON.stringify(errors));
  `, ...files.map(name => join(dir, name))], { encoding: "utf8" });
  assert.deepEqual(JSON.parse(errors), []);
});
