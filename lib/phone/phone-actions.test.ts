import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { RUNNER_VERSION } from "../../phone/runner/contracts.mjs";
import { appsActions, PHONE_ACTIONS, refusalOf, type PhoneAction } from "./phone-actions.ts";
import { appsCheck, appsRunnerGate, directChunkGate } from "./apps-runner-gate.ts";
import { createPhoneAppsApi } from "./phone-apps-api.ts";
import { parsePhoneError, parseUnavailable } from "./phone-response.ts";
import { createRunnerCapabilities } from "./runner-capabilities.ts";

const ID = "11111111-1111-4111-8111-111111111111";
const EVERY = [...new Set(Object.values(PHONE_ACTIONS).flatMap((action): readonly string[] => action.needs)), "directChunk"];
const OLD = RUNNER_VERSION - 1;
const chunk = Buffer.from("chunk");
const operation = { id: ID, source: "upload", filename: "app.apk", stage: "uploading", bytesReceived: 0, totalBytes: 5, canCancel: true };
const fetchJob = { id: ID, url_host: "example.com", dest: "/sdcard/a", stage: "downloading", bytes_received: 0, total_bytes: null, created_at: "x", updated_at: "x", can_cancel: true };
const open = { packageId: "com.example.app" }, link = { source: "url", url: "https://example.com/a.apk" }, upload = { source: "upload", filename: "app.apk", totalBytes: 5 };

type Call = [method: string, route: string, body?: Record<string, unknown>];
const health = (capabilities: string[], version: number | null = RUNNER_VERSION) => () => Response.json({ ok: true, ...(version === null ? {} : { version }), capabilities });

/** The real Apps API, checks and cache over a fake runner. It counts everything that a refused request must not do. */
function setup(answer: () => Response, { authKind = "agent" as "agent" | "session", owned = true, signedIn = true } = {}) {
  const count = { health: 0, runner: 0, tickets: 0, claims: 0, releases: 0, quota: 0 };
  const state = { answer, slot: "earlier-install" as string | undefined };
  const capabilities = createRunnerCapabilities(async () => { count.health++; return state.answer(); });
  const runner = appsRunnerGate(capabilities, async (_user, _id, path: string, options: { method: string }) => {
    count.runner++;
    if (path === "/apps") return Response.json({ apps: [] });
    if (path === "/apps/open") return Response.json({ ok: true });
    if (path === "/app-installs" && options.method === "GET") return Response.json({ operations: [operation] });
    if (path === "/file-fetches" && options.method === "GET") return Response.json({ fetches: [] });
    return Response.json(path.startsWith("/file-fetches") ? fetchJob : operation);
  });
  const api = createPhoneAppsApi({ user: async () => signedIn ? { id: 7, authKind } : null,
    phone: () => owned ? { state: "running", android_state: "ready", codespace_name: "phone-a" } : undefined, runner, check: appsCheck(capabilities),
    direct: directChunkGate(capabilities, async () => { count.tickets++; return { url: "https://phone-a-8791.app.github.dev", ticket: "t", exp: 1 }; }),
    relay: { allowance: async () => ({ used: 0, limit: 1e9, left: 1e9, resetsAt: new Date().toISOString() }), add: async () => { count.quota++; } },
    sharedAdmission: { current: async () => state.slot, claim: async (_user, _phone, key) => { count.claims++; state.slot = key; return true; },
      release: async (_user, _phone, key) => { count.releases++; if (state.slot === key) state.slot = undefined; } } });
  const call = async ([method, route, body]: Call) => {
    const headers: Record<string, string> = method === "PUT" ? { "content-type": "application/octet-stream", "x-upload-offset": "0",
      "x-chunk-sha256": createHash("sha256").update(chunk).digest("hex") } : { "content-type": "application/json" };
    if (authKind === "session" && method !== "GET") headers.origin = "https://emuly.test";
    const json = body && route !== "apps/open" ? { key: randomUUID(), ...body } : body;
    const response = await api(new Request(`https://emuly.test/v1/phones/p1/${route}`, { method, headers,
      body: method === "PUT" ? chunk : json ? JSON.stringify(json) : undefined }), "p1", route.split("?")[0].split("/"));
    return { status: response.status, body: await response.json() as Record<string, unknown> };
  };
  return { call, count, state };
}

/** One row for each action: a call that uses it, and the capability that this call must not run without. */
const ROWS: [PhoneAction, Call, string][] = [
  ["list", ["GET", "apps"], "appsInventory"],
  ["open", ["POST", "apps/open", open], "appLaunch"],
  ["restart", ["POST", "apps/open", { ...open, restart: true }], "appReset"],
  ["clear_data", ["POST", "apps/open", { ...open, clear_data: true }], "appReset"],
  ["url_install", ["POST", "app-installs", link], "urlInstall"],
  ["apk_upload", ["POST", "app-installs?direct=1", upload], "apkUpload"],
  ["apk_upload", ["PUT", `app-installs/${ID}/content`], "apkUpload"],
  ["apk_upload", ["POST", `app-installs/${ID}/complete`], "apkUpload"],
  ["install_flags", ["POST", "app-installs", { ...link, grantPermissions: true }], "apkInstallFlags"],
  ["install_flags", ["POST", "app-installs?direct=1", { ...upload, abi: "x86_64" }], "apkInstallFlags"],
  ["file_fetch", ["POST", "file-fetches", { url: "https://example.com/a", dest: "/sdcard/a" }], "fileFetch"],
  ["file_fetch", ["GET", "file-fetches"], "fileFetch"],
];
const NOTHING = { runner: 0, tickets: 0, claims: 0, releases: 0, quota: 0 };

test("the rows below cover each Apps action in the map", () => {
  assert.deepEqual([...new Set(ROWS.map(row => row[0]))].sort(), Object.keys(PHONE_ACTIONS).filter(name => name !== "live_feed" && name !== "installs").sort());
});

for (const [action, call, need] of ROWS) {
  test(`131-A1, A4: ${action} (${call[0]} ${call[1]}) needs ${need} and no other feature's capability`, async () => {
    const needed: string[] = appsActions(`/${call[1].split("?")[0]}`, call[2]).flatMap(name => [...PHONE_ACTIONS[name].needs]);
    assert.ok(needed.includes(need));
    const enough = setup(health(needed));
    assert.ok((await enough.call(call)).status < 300, "exactly its own capabilities are enough");
    assert.equal(enough.count.runner, 1);

    for (const [version, status, error] of [[RUNNER_VERSION, 422, "unsupported_action"], [RUNNER_VERSION + 1, 422, "unsupported_action"],
      [OLD, 503, "runner_update_required"], [null, 503, "runner_update_required"]] as const) {
      const { call: send, count, state } = setup(health(EVERY.filter(name => name !== need), version));
      const refused = await send(call);
      assert.deepEqual([refused.status, refused.body.error], [status, error], `version ${version}`);
      assert.ok(String(refused.body.message).startsWith(PHONE_ACTIONS[action].name), String(refused.body.message));
      assert.deepEqual(count, { ...NOTHING, health: 1 }, "a refused request does nothing");
      assert.equal(state.slot, "earlier-install", "the slot of the install that runs stays");
    }
  });
}

test("131-A5: a failed, broken or missing /health means try again, for each action, and does nothing", async () => {
  for (const answer of [() => Response.json({}, { status: 502 }), () => new Response("<html>"), () => { throw new Error("no route"); },
    () => Response.json({ ok: true, version: RUNNER_VERSION })]) {
    for (const [, call] of ROWS) {
      const { call: send, count, state } = setup(answer);
      const refused = await send(call);
      assert.deepEqual([refused.status, refused.body.error], [502, "connection_unavailable"], call.join(" "));
      assert.deepEqual(count, { ...NOTHING, health: 1 });
      assert.equal(state.slot, "earlier-install");
    }
  }
  const first = await setup(() => Response.json({ ok: true, version: 3 })).call(["GET", "apps"]);
  assert.equal(first.body.error, "runner_update_required", "the first runners sent a version and no list");
});

test("131-A4: login and owner come before the feature check", async () => {
  for (const [options, status] of [[{ signedIn: false }, 401], [{ owned: false }, 404]] as const) {
    const { call, count } = setup(health([]), options);
    assert.equal((await call(["POST", "app-installs", upload])).status, status);
    assert.deepEqual(count, { ...NOTHING, health: 0 });
  }
});

test("an install can be read, listed and cancelled on a runner that cannot upload, but it gets no chunk ticket", async () => {
  const { call, count } = setup(health(EVERY.filter(name => name !== "apkUpload")));
  for (const read of [["GET", "app-installs"], ["GET", `app-installs/${ID}`], ["POST", `app-installs/${ID}/cancel`], ["GET", `app-installs/${ID}?direct=1`]] as Call[]) {
    const reply = await call(read);
    assert.equal(reply.status, 200, read.join(" "));
    assert.equal(reply.body.direct, undefined);
  }
  assert.equal(count.tickets, 0);
  const full = setup(health(EVERY));
  assert.ok((await full.call(["GET", `app-installs/${ID}?direct=1`])).body.direct, "a full runner gives the ticket");
});

test("131-A6: 20 app lists and a 25-chunk upload ask /health once", async () => {
  for (const authKind of ["agent", "session"] as const) {
    const { call, count } = setup(health(EVERY), { authKind });
    for (let i = 0; i < 20; i++) await call(["GET", "apps"]);
    await call(["POST", "app-installs?direct=1", upload]);
    for (let i = 0; i < 25; i++) assert.equal((await call(["PUT", `app-installs/${ID}/content`])).status, 200);
    await call(["POST", `app-installs/${ID}/complete`]);
    assert.deepEqual([count.health, count.runner, count.tickets], [1, 47, 1], authKind);
  }
});

test("131-A5: the app list tells the dashboard the same answer that a click gets, also when the list is refused", async () => {
  const clicks = { open: ["POST", "apps/open", open], url_install: ["POST", "app-installs", link], apk_upload: ["POST", "app-installs", upload] } as Record<string, Call>;
  for (const missing of [[], ["apkUpload"], ["urlInstall"], ["appLaunch"], ["appsInventory", "apkUpload"], ["fileFetch"]]) {
    for (const version of [RUNNER_VERSION, OLD]) {
      const answer = health(EVERY.filter(name => !missing.includes(name)), version);
      const dashboard = setup(answer, { authKind: "session" }), agent = setup(answer);
      const list = await dashboard.call(["GET", "apps"]);
      assert.equal(dashboard.count.health, 1, "the list pays no second request");
      assert.equal(list.status, missing.includes("appsInventory") ? version === OLD ? 503 : 422 : 200);
      const known = parseUnavailable(list.body) as Record<string, unknown>;
      for (const [control, click] of Object.entries(clicks)) {
        const reply = await agent.call(click);
        assert.deepEqual(known[control], reply.status < 300 ? undefined : parsePhoneError(reply.body), `${control} without ${missing}`);
      }
      assert.equal((await agent.call(["GET", "apps"])).body.unavailable, undefined, "an agent gets the answer from its call");
    }
  }
});

test("an update by another process reaches the dashboard on the next list, and a failed check locks no control", async () => {
  const { call, state } = setup(health(EVERY.filter(name => name !== "apkUpload"), OLD), { authKind: "session" });
  assert.equal(parseUnavailable((await call(["GET", "apps"])).body).apk_upload?.error, "runner_update_required");
  state.answer = health(EVERY);
  assert.equal((await call(["GET", "apps"])).body.unavailable, undefined);
  const failed = await setup(() => new Response("", { status: 502 }), { authKind: "session" }).call(["GET", "apps"]);
  assert.equal(failed.body.error, "connection_unavailable");
  assert.equal(failed.body.unavailable, undefined);
});

test("a path with no action cannot run", () => {
  assert.throws(() => appsActions("/new-route"));
  assert.equal(refusalOf({ status: "ok", version: RUNNER_VERSION, capabilities: [] }, ["live_feed"])?.reason, "unsupported");
});
