import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { test } from "node:test";
import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { pathToFileURL } from "node:url";
import { createClient } from "../data/async-database.ts";
import { migrate } from "../data/database.ts";
import { openTestDatabase } from "../data/test-database.ts";
import { userSettings } from "../data/settings.ts";
import { createGitHubClient, PHONE_MACHINE } from "../github/github.ts";
import { createPhoneService } from "./phone-mutations.ts";
import { openPhone } from "./open-phone.ts";
import { createPhoneApi } from "./phone-api.ts";

// Run the server action itself without a Next request context.
async function loadAction() {
  const mocks = new Map([
    ["next/navigation", "export function redirect() {}"],
    ["next/cache", "export function revalidatePath() {}"],
    ["next/headers", "export const headers = () => globalThis.creationFixture.headers"],
    ["../../lib/auth/auth", "export const requireUser = () => globalThis.creationFixture.user"],
    ["../../lib/data/async-db", "export const asyncDb = () => globalThis.creationFixture.database"],
    ["../../lib/diagnostics/api-usage-route", "export function countAction() {}"],
    ["../../lib/phone/phone-control", "export const phoneControl = () => globalThis.creationFixture.service;"],
  ]);
  const hooks = registerHooks({
    resolve(name, context, next) {
      const source = mocks.get(name);
      if (source) return { shortCircuit: true, url: "data:text/javascript," + encodeURIComponent(source) };
      return next(name.startsWith("../../lib/") && !name.endsWith(".ts") ? name + ".ts" : name, context);
    },
  });
  try {
    const { templateRepository } = await import("./phone-template.ts");
    const { mutatePhone } = await import("../../app/actions/phones.ts");
    const { clientIp } = await import("../auth/agent.ts");
    return { templateRepository, mutatePhone, clientIp };
  } finally { hooks.deregister(); }
}

type Body = Record<string, unknown>;
const custom = { TEMPLATE_REPO: "fixture/fork", TEMPLATE_REPOSITORY_ID: "123" };
const paths = { ...custom, DEVCONTAINER_PATH: "standard.json", PLAYSTORE_DEVCONTAINER_PATH: "play.json" };
const play = { idle_timeout_min: 30, device_preset: "pixel_9", play_store: true };
const idle = { idle_timeout_min: 30 };
const cases: [string, Body, Record<string, string>?, number?][] = [
  ["default", {}], ["standard", idle], ["play", play],
  ["custom", idle, custom], ["customPlay", play, custom], ["paths", idle, paths], ["pathsPlay", play, paths],
  ["templateRef", idle, { TEMPLATE_REF: "feature/test" }], ["private", idle], ["agent", idle],
  ["noId", idle, { TEMPLATE_REPO: custom.TEMPLATE_REPO }], ["badRef", idle, { TEMPLATE_REF: "bad ref" }],
  ...["dev..test", "main.", "-dev", "HEAD", "/dev", "dev/", "dev//test", "dev/.test", "dev.lock/test", "x".repeat(101)]
    .map(ref => ["badRef:" + ref, idle, { TEMPLATE_REF: ref }] as [string, Body, Record<string, string>]),
  ["missing", idle, {}, 0], ["500", idle, {}, 500], ["403", idle, {}, 403], ["404", idle, {}, 404],
  ...["idle_timeout_min", "device_preset", "play_store"].flatMap(field =>
    [null, "", {}, ...(field === "play_store" ? ["yes", "on", "true"] : ["unknown"])].map(value =>
      [field + JSON.stringify(value), { ...idle, [field]: value }] as [string, Body])),
  ...["location", "unknown", "homeRepair", "repository", "repository_id", "machine", "devcontainer_path", "image", "ref", "android_version"]
    .map(field => [field, { ...idle, [field]: "override" }] as [string, Body]),
];

test("dashboard and API creation through SQLite and GitHub, including quota on immediate retry", { timeout: 30000 }, async t => {
  const { templateRepository, mutatePhone, clientIp } = await loadAction();
  const directory = mkdtempSync(join(tmpdir(), "emuly-create-"));
  const path = join(directory, "test.db");
  const db = openTestDatabase(path);
  const database = createClient({ url: pathToFileURL(path).href });
  t.after(async () => {
    Reflect.deleteProperty(globalThis, "creationFixture");
    database.close();
    db.close();
    globalThis.gc?.();
    await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
  });
  let expected: Body = {};
  let id = 0;
  let status = 200;
  const posts: Body[] = [];
  const github = createGitHubClient({ database, accessToken: async () => "fixture", fetch: async (url, init) => {
    if (String(url).endsWith("/machines")) return status && status !== 200
      ? Response.json({ message: "fixture failure" }, { status })
      : Response.json({ machines: status ? [PHONE_MACHINE] : [] });
    assert.equal(init?.method, "POST");
    assert.equal(String(url), "https://api.github.com/user/codespaces");
    const pending = db.prepare("SELECT state, device_preset, play_store FROM phones WHERE user_id=?").get(id)!;
    assert.deepEqual({ ...pending }, { state: "pending", device_preset: expected.device_preset ?? "generic", play_store: Number(expected.play_store ?? false) });
    const post = JSON.parse(String(init.body));
    delete post.display_name;
    if (post.client_ip === "1.0.0.9") post.client_ip = "public";
    posts.push(post);
    return Response.json({ id, name: "fixture-" + id, state: "Provisioning", machine: PHONE_MACHINE });
  } });
  const service = createPhoneService({ database, github, encrypt: () => Buffer.from("fixture"),
    clock: () => Date.UTC(2026, 10, 7) + id * 60000, sleep: () => new Promise<void>(() => {}) });
  function configure(settings: Record<string, string>) {
    for (const key of [...Object.keys(paths), "TEMPLATE_REF"]) {
      if (settings[key]) process.env["EMULY_" + key] = settings[key];
      else delete process.env["EMULY_" + key];
    }
  }
  for (const [label, body, settings = {}, code = 200] of cases) {
    let formResult;
    for (const path of ["form", "api"]) {
      if (path === "form" && label === "agent") continue;
      id++;
      db.prepare(`INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at)
        VALUES (?, ?, ?, ?, 'codespace', '2026-11-01', '2026-11-01')`).run(id, id, "fixture-" + id, Buffer.from("fixture"));
      db.prepare("INSERT INTO user_settings(user_id, default_idle_min) VALUES (?, 45)").run(id);
      const user = { id, authKind: label === "agent" ? "agent" as const : "session" as const };
      const headers = new Headers({ origin: "https://fixture.test", "content-type": "application/json",
        "x-forwarded-for": label === "private" ? "10.0.0.5" : "1.0.0.9" });
      Object.assign(globalThis, { creationFixture: { user, headers, service, database } });
      expected = body;
      configure(settings);
      status = code;
      posts.length = 0;
      const api = createPhoneApi({ baseUrl: () => "https://fixture.test", user: async () => user, service, template: templateRepository, clientIp,
        defaults: uid => userSettings(database, uid), usage: () => { throw new Error("unused"); } });
      const send = (input: Body) => api.create(new Request("https://fixture.test/v1/phones",
        { method: "POST", headers, body: JSON.stringify(input) }));
      let reply;
      if (path === "form") {
        const form = new FormData();
        form.set("operation", "create");
        for (const [key, value] of Object.entries(body)) {
          const field = key.replace(/_([a-z])/g, (_, c) => c.toUpperCase());
          form.set(field, value === true ? "1" : value && typeof value === "object" ? new Blob() : String(value));
        }
        reply = (await mutatePhone({ message: "" }, form)).message;
      } else {
        const res = await send(body);
        let text = await res.text();
        if (res.ok) {
          const phone = db.prepare("SELECT id FROM phones WHERE user_id=?").get(id)?.id;
          assert.ok(typeof phone === "string");
          const wait = `/v1/phones/${phone}?wait_for=ready&timeout_s=60`;
          assert.equal(text, JSON.stringify({ id: phone, status: "starting", wait,
            open_phone: openPhone("https://fixture.test", phone),
            message: `Create accepted. GET ${wait} answers when Android is ready, or after 60 s. Repeat it until done is true.` }));
          text = text.replaceAll(phone, "phone-fixture");
        }
        reply = [res.status, text];
      }
      const rows = db.prepare("SELECT state, repo_full_name, machine, idle_timeout_min, device_preset, play_store, home_repair FROM phones WHERE user_id=?").all(id);
      const events = db.prepare("SELECT message FROM events WHERE user_id=? ORDER BY id").all(id).map(e => e.message);
      const initial = posts.slice();
      configure({});
      status = 200;
      expected = {};
      const retry = (await send({})).status;
      const result = { rows, events, posts: initial, retry };
      if (process.env.EMULY_CREATION_REPORT) console.log(JSON.stringify({ label, path, reply, ...result }));
      const context = label + " " + path;
      const created = initial.length === 1;
      if (typeof reply === "string" && !created) {
        if (label.startsWith("device_preset")) assert.match(reply, /phone type/);
        if (label.startsWith("idle_timeout_min")) assert.match(reply, /idle timeout/);
        if (label.startsWith("play_store")) assert.match(reply, /Google Play/);
      }
      const reserved = rows.length === 1;
      assert.equal(events.filter(message => message === "create requested").length, rows.length, context);
      assert.equal(retry, reserved ? 429 : 201, context);
      assert.equal(initial.length, rows[0]?.state === "booting" ? 1 : 0, context);
      if (typeof reply === "string") {
        assert.equal(reply.startsWith("Phone created."), created, context);
        formResult = result;
      } else {
        assert.equal(reply[0], created ? 201 : code === 500 ? 409 : 400, context);
      }
      if (created) {
        assert.equal(rows[0].machine, PHONE_MACHINE.name, context);
        assert.equal(rows[0].repo_full_name, settings.TEMPLATE_REPO ?? "codewarnab/emuly", context);
        assert.equal(initial[0].client_ip, label === "private" ? undefined : "public", context);
        assert.equal(rows[0].home_repair, label === "agent" ? 0 : 1, context);
      }
      if (code === 0 || code === 500) {
        assert.equal(initial.length, 0, context);
        assert.equal(rows[0]?.state, "error", context);
      } else if (["default", "standard", "play", "custom", "customPlay", "paths", "pathsPlay", "templateRef", "private", "403", "404", "agent"].includes(label)
        || (path === "api" && label.endsWith("null"))) {
        assert.ok(created, context);
        const google = body.play_store === true;
        const expectedPath = settings.TEMPLATE_REPO
          ? settings[google ? "PLAYSTORE_DEVCONTAINER_PATH" : "DEVCONTAINER_PATH"]
          : `.devcontainer/phone${google ? "-playstore" : ""}/devcontainer.json`;
        assert.deepEqual(initial[0], {
          repository_id: settings.TEMPLATE_REPO ? 123 : 1448948156, machine: "standardLinux32gb",
          idle_timeout_minutes: 240, retention_period_minutes: 43200,
          ...(expectedPath && { devcontainer_path: expectedPath }),
          ...(settings.TEMPLATE_REF && { ref: settings.TEMPLATE_REF }),
          ...(label !== "private" && { client_ip: "public" }),
        }, context);
        assert.equal(rows[0].idle_timeout_min, body.idle_timeout_min ?? 45, context);
        assert.equal(rows[0].device_preset, google ? "pixel_9" : "generic", context);
        assert.equal(rows[0].play_store, Number(google), context);
      } else {
        assert.deepEqual(result, { rows: [], posts: [], events: [], retry: 201 }, context);
      }
      if (path === "api" && formResult && !label.endsWith("null")) {
        assert.deepEqual(result, formResult, context);
      }
    }
  }
  const before = db.prepare("SELECT * FROM phones ORDER BY id").all();
  migrate(db);
  assert.deepEqual(db.prepare("SELECT * FROM phones ORDER BY id").all(), before);
});
