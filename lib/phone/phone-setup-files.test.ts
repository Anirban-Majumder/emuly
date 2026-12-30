import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { posix } from "node:path";
import { PHONE_IMAGES } from "../shared/phone-images.ts";
import { SETUP_FILES, setupFiles, type PhoneConfiguration } from "./phone-setup-files.ts";

const CONFIGURATIONS = Object.keys(PHONE_IMAGES) as PhoneConfiguration[];
/** These start or read setup files, and setup does not upload them from phone/. */
const STARTERS = ["lib/phone/phone-setup.ts", ...Object.values(PHONE_IMAGES).map(image => image.devcontainerPath)];
/** Setup makes this one from Next's compiled ws. */
const GENERATED = "runner/ws.cjs";

/** The files that `path` imports, sources or runs, relative to phone/. */
function needs(path: string, source: string) {
  const code = source.split("\n").filter(line => !/^\s*(#|\/\/|\*)/.test(line)).join("\n");
  const found = new Set<string>();
  // import ... from "./x.mjs", import("./x.mjs") and new URL("./x.mjs", ...).
  if (/^runner\/.*\.mjs$/.test(path)) for (const match of code.matchAll(/["'](\.{1,2}\/[\w./-]+\.[mc]js)["']/g)) found.add(posix.join("runner", match[1]!));
  // The runner starts scripts by name: script("stop.sh") and join(ROOT, "scripts", "boot.sh").
  for (const match of code.matchAll(/(?:script\(|"scripts", )"([\w-]+\.sh)"/g)) found.add(`scripts/${match[1]}`);
  // boot.sh: "$(cd "$(dirname "$0")/../runner" && pwd)/egress-dns.mjs".
  for (const match of code.matchAll(/\/runner" && pwd\)\/([\w-]+\.mjs)/g)) found.add(`runner/${match[1]}`);
  // source "$(dirname "$0")/env.sh", bash scripts/setup.sh and node runner/runner.mjs. Not phone/scripts/: that is the
  // repository copy, which the prebuild runs before setup uploads anything.
  for (const match of code.matchAll(/\$\(dirname "[^)]*\)\/([\w-]+\.(?:sh|py))/g)) found.add(`scripts/${match[1]}`);
  if (!path.endsWith(".mjs")) for (const match of code.matchAll(/(?<!phone\/)\b((?:scripts|runner)\/[\w-]+\.(?:sh|py|mjs))\b/g)) found.add(match[1]!);
  return found;
}

/** What is wrong with one resolved list. Empty: the phone gets every file that its files use. */
function problems(files: readonly string[]) {
  const uploaded = new Set([...files, GENERATED]);
  const found = files.filter((file, index) => files.indexOf(file) !== index).map(file => `${file} is in the list twice`);
  if (files[0] !== "scripts/progress.sh") found.push("setupScript() sources the first file, so it must be scripts/progress.sh");
  const present = files.filter(file => existsSync(`phone/${file}`));
  found.push(...files.filter(file => !present.includes(file)).map(file => `phone/${file} does not exist`));
  for (const [name, path] of [...STARTERS.map(path => [path, path]), ...present.map(file => [file, `phone/${file}`])] as [string, string][]) {
    for (const target of needs(name, readFileSync(path, "utf8"))) if (!uploaded.has(target)) found.push(`${name} needs ${target}, which is not in the list`);
  }
  return found;
}

for (const configuration of CONFIGURATIONS) {
  test(`${configuration}: every uploaded file exists once, and every file that it uses is uploaded too`, () => {
    assert.deepEqual(problems(setupFiles(configuration)), []);
  });

  test(`${configuration}: a duplicate, a file that does not exist and any file left out are found`, () => {
    const files = setupFiles(configuration);
    assert.notDeepEqual(problems([...files, files[5]!]), []);
    assert.notDeepEqual(problems([...files, "scripts/no-such-file.sh"]), []);
    const unnoticed = files.filter(left => !problems(files.filter(file => file !== left)).some(problem => problem.includes(` needs ${left},`)));
    assert.deepEqual(unnoticed, [], "the check does not notice that these are gone");
  });
}

test("setup and runner files need no Android file, so another configuration can use them alone", () => {
  const shared = new Set([...SETUP_FILES.filter(([group]) => group === "setup" || group === "runner").map(([, file]) => file), GENERATED]);
  for (const file of shared) if (file !== GENERATED) {
    assert.deepEqual([...needs(file, readFileSync(`phone/${file}`, "utf8"))].filter(target => !shared.has(target)), [], file);
  }
});

test("a configuration without a list is refused, not given an empty or partial one", () => {
  for (const unknown of ["ios", "", "toString"]) assert.throws(() => setupFiles(unknown as PhoneConfiguration), /no setup files/);
});
