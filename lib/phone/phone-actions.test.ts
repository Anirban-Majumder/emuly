import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { RUNNER_VERSION } from "../../phone/runner/contracts.mjs";
import { CAPABILITIES } from "../../phone/runner/health.mjs";
import { appsActions, PHONE_ACTIONS, refusalOf, type PhoneAction } from "./phone-actions.ts";
import { appsCheck, directChunkGate } from "./apps-runner-gate.ts";
import { createPhoneAppsApi } from "./phone-apps-api.ts";
import { parsePhoneError, parseUnavailable } from "./phone-response.ts";
import { createRunnerCapabilities } from "./runner-capabilities.ts";
import { addAgentHelp } from "../agent-help.ts";
import { V1_ROUTES } from "../v1-routes.ts";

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
  const runner = async (_user: number, _id: string, path: string, options: { method: string }) => {
    count.runner++;
    if (path === "/apps") return Response.json({ apps: [] });
    if (path === "/apps/open") return Response.json({ ok: true });
    if (path === "/app-installs" && options.method === "GET") return Response.json({ operations: [operation] });
    if (path === "/file-fetches" && options.method === "GET") return Response.json({ fetches: [] });
    return Response.json(path.startsWith("/file-fetches") ? fetchJob : operation);
  };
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
  return { call, count, state, capabilities };
}

/** One row for each action: a call that uses it, the capability that belongs to the action, and all that the call needs. */
const ROWS: [PhoneAction, Call, string, string[]][] = [
  ["list", ["GET", "apps"], "appsInventory", ["appsInventory"]],
  ["open", ["POST", "apps/open", open], "appLaunch", ["appLaunch"]],
  ["restart", ["POST", "apps/open", { ...open, restart: true }], "appReset", ["appLaunch", "appReset"]],
  ["clear_data", ["POST", "apps/open", { ...open, clear_data: true }], "appReset", ["appLaunch", "appReset"]],
  ["url_install", ["POST", "app-installs", link], "urlInstall", ["urlInstall"]],
  ["apk_upload", ["POST", "app-installs?direct=1", upload], "apkUpload", ["apkUpload"]],
  ["apk_upload", ["PUT", `app-installs/${ID}/content`], "apkUpload", ["apkUpload"]],
  ["apk_upload", ["POST", `app-installs/${ID}/complete`], "apkUpload", ["apkUpload"]],
  ["install_flags", ["POST", "app-installs", { ...link, grantPermissions: true }], "apkInstallFlags", ["urlInstall", "apkInstallFlags"]],
  ["install_flags", ["POST", "app-installs?direct=1", { ...upload, abi: "x86_64" }], "apkInstallFlags", ["apkUpload", "apkInstallFlags"]],
  ["file_fetch", ["POST", "file-fetches", { url: "https://example.com/a", dest: "/sdcard/a" }], "fileFetch", ["fileFetch"]],
  ["file_fetch", ["GET", "file-fetches"], "fileFetch", ["fileFetch"]],
];
const NOTHING = { runner: 0, tickets: 0, claims: 0, releases: 0, quota: 0 };

test("this server's own runner can do every action in the map, and gets direct chunks", () => {
  assert.deepEqual(EVERY.filter(name => !(CAPABILITIES as readonly string[]).includes(name)), []);
});

test("the rows below cover each Apps action in the map", () => {
  assert.deepEqual([...new Set(ROWS.map(row => row[0]))].sort(), Object.keys(PHONE_ACTIONS).filter(name => name !== "live_feed" && name !== "installs").sort());
});

for (const [action, call, need, needed] of ROWS) {
  test(`131-A1, A4: ${action} (${call[0]} ${call[1]}) needs ${need} and no other feature's capability`, async () => {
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
    () => Response.json({ ok: true, version: RUNNER_VERSION }), () => Response.json({ ok: false, version: OLD, capabilities: EVERY }),
    () => Response.json({ ok: true, version: OLD, capabilities: "apkUpload" })]) {
    for (const [, call] of ROWS) {
      const { call: send, count, state } = setup(answer);
      const refused = await send(call);
      assert.deepEqual([refused.status, refused.body.error], [502, "connection_unavailable"], call.join(" "));
      assert.deepEqual(count, { ...NOTHING, health: 1 });
      assert.equal(state.slot, "earlier-install");
    }
  }
  for (const first of [{ ok: true, version: 3 }, { ok: true }]) {
    const { call, count } = setup(() => Response.json(first));
    assert.equal((await call(["GET", "apps"])).body.error, "runner_update_required", "the first runners sent no list, and the very first no version");
    assert.deepEqual(count, { ...NOTHING, health: 1 });
  }
});

test("131-A4: a report that is not kept is asked for once, before the claim, so a fault after it leaves the slot alone", async () => {
  const made: ReturnType<typeof setup> = setup(() => {
    made.capabilities.forget(7, "another-phone"); // So this answer is not kept.
    return made.count.health === 1 ? health(EVERY)() : Response.json({}, { status: 502 });
  });
  assert.ok((await made.call(["POST", "app-installs", link])).status < 300);
  assert.deepEqual([made.count.health, made.count.runner, made.count.claims, made.count.releases], [1, 1, 1, 0]);
});

test("130-A1: 20 app lists of the panel ask a limited runner once", async () => {
  for (const missing of ["apkUpload", "urlInstall", "appLaunch"]) {
    const { call, count } = setup(health(EVERY.filter(name => name !== missing)), { authKind: "session" });
    for (let i = 0; i < 20; i++) assert.equal(Object.keys((await call(["GET", "apps"])).body.unavailable as object).length, 1, missing);
    assert.equal(count.health, 1, missing);
  }
});

test("130-A5: the panel gets its controls back at once after another process updated an old runner", async () => {
  const { call, count, state } = setup(health(EVERY.filter(name => name !== "apkUpload"), OLD), { authKind: "session" });
  assert.ok((await call(["GET", "apps"])).body.unavailable);
  assert.equal(count.health, 1);
  state.answer = health(EVERY);
  assert.equal((await call(["GET", "apps"])).body.unavailable, undefined);
  assert.equal(count.health, 2);
});

test("the panel's list still works from the kept report when an old runner does not answer the second question", async () => {
  const { call, count, state } = setup(health(EVERY.filter(name => name !== "apkUpload"), OLD), { authKind: "session" });
  await call(["GET", "apps"]);
  for (const answer of [() => Response.json({}, { status: 502 }), () => { throw new Error("no route"); }]) {
    state.answer = answer;
    const reply = await call(["GET", "apps"]);
    assert.equal(reply.status, 200);
    assert.ok((reply.body.unavailable as Record<string, unknown>).apk_upload);
  }
  assert.equal(count.health, 3);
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

test("130-A6: a runner without directChunk is asked once for 20 ticket requests, and never gives a ticket", async () => {
  const { call, count } = setup(health(EVERY.filter(name => name !== "directChunk")));
  for (let i = 0; i < 20; i++) assert.equal((await call(["GET", `app-installs/${ID}?direct=1`])).body.direct, undefined);
  assert.deepEqual([count.health, count.runner, count.tickets], [1, 20, 0]);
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

for (const [status, version, reason] of [
  ["incomplete", OLD, "outdated"], ["incomplete", null, "outdated"], ["incomplete", RUNNER_VERSION, "unknown"],
  ["failed", OLD, "unknown"], ["failed", null, "unknown"], ["failed", RUNNER_VERSION, "unknown"],
  ["ok", OLD, "outdated"], ["ok", null, "outdated"], ["ok", RUNNER_VERSION, "unsupported"],
] as const) {
  test(`131-A5: a report "${status}" with ${version === null ? "no" : version === OLD ? "an old" : "a current"} version, without the capability, is ${reason}`, () => {
    assert.deepEqual(refusalOf({ status, version, capabilities: [] }, ["apk_upload"]), { action: "apk_upload", reason });
  });
}
test("131-A5: no report at all is unknown", () => {
  assert.deepEqual(refusalOf(null, ["apk_upload"]), { action: "apk_upload", reason: "unknown" });
});

test("a path with no action cannot run", () => {
  assert.throws(() => appsActions("/new-route"));
  assert.equal(refusalOf({ status: "ok", version: RUNNER_VERSION, capabilities: [] }, ["live_feed"])?.reason, "unsupported");
});

/** All install options. A suggested way that lost one would install something else and report success. */
const OPTIONS = { allowDowngrade: true, grantPermissions: true, abi: "x86_64" };
const REFUSED: [name: string, call: Call, runnerHas: string[], message: string, fix: Record<string, unknown> | undefined][] = [
  ["an upload, with links", ["POST", "app-installs?direct=1", upload], ["urlInstall"],
    "Uploading an APK is not supported on this phone. Install the app from a public HTTPS link instead.",
    { method: "POST", path: "/v1/phones/p1/app-installs", body: { source: "url", key: "", url: "<public HTTPS link to the APK>" } }],
  ["an upload with every option, with links", ["POST", "app-installs?direct=1", { ...upload, ...OPTIONS }], ["urlInstall", "apkInstallFlags"],
    "Uploading an APK is not supported on this phone. Install the app from a public HTTPS link instead.",
    { method: "POST", path: "/v1/phones/p1/app-installs", body: { source: "url", key: "", url: "<public HTTPS link to the APK>", ...OPTIONS } }],
  ["a link with every option, with direct uploads", ["POST", "app-installs", { ...link, ...OPTIONS }], ["apkUpload", "directChunk", "apkInstallFlags"],
    "Installing from a link is not supported on this phone. Upload the APK file instead.",
    { method: "POST", path: "/v1/phones/p1/app-installs?direct=1", body: { source: "upload", key: "", filename: "<name>.apk", totalBytes: "<APK size in bytes>", ...OPTIONS } }],
  ["an upload, without links", ["POST", "app-installs?direct=1", upload], ["adbPassthrough", "appLaunch"], "Uploading an APK is not supported on this phone.", undefined],
  ["an upload with -g, when a link install cannot take -g", ["POST", "app-installs?direct=1", { ...upload, grantPermissions: true }], ["urlInstall"],
    "Uploading an APK is not supported on this phone.", undefined],
  ["a link, with direct uploads", ["POST", "app-installs", link], ["apkUpload", "directChunk"],
    "Installing from a link is not supported on this phone. Upload the APK file instead.",
    { method: "POST", path: "/v1/phones/p1/app-installs?direct=1", body: { source: "upload", key: "", filename: "<name>.apk", totalBytes: "<APK size in bytes>" } }],
  ["a link, when an upload needs the limited relay", ["POST", "app-installs", link], ["apkUpload"], "Installing from a link is not supported on this phone.", undefined],
  ["-g", ["POST", "app-installs", { ...link, grantPermissions: true }], ["urlInstall", "apkUpload", "directChunk", "adbPassthrough"],
    "APK not installed. Installing with -g or --abi is not supported on this phone.", undefined],
  ["clear_data, with adb", ["POST", "apps/open", { ...open, clear_data: true, restart: true }], ["appLaunch", "adbPassthrough"],
    "Clearing an app's data is not supported on this phone. The app was not opened. Clear its data with adb (pm clear), then open it.",
    { method: "POST", path: "/v1/phones/p1/adb", body: { args: ["shell", "pm", "clear", "com.example.app"] }, then: { method: "POST", path: "/v1/phones/p1/apps/open", body: open } }],
  ["restart, with adb", ["POST", "apps/open", { ...open, restart: true }], ["appLaunch", "adbPassthrough"],
    "Restarting an app is not supported on this phone. The app was not opened. Stop it with adb (am force-stop), then open it.",
    { method: "POST", path: "/v1/phones/p1/adb", body: { args: ["shell", "am", "force-stop", "com.example.app"] }, then: { method: "POST", path: "/v1/phones/p1/apps/open", body: open } }],
  ["restart, without adb", ["POST", "apps/open", { ...open, restart: true }], ["appLaunch"], "Restarting an app is not supported on this phone.", undefined],
  ["a file fetch", ["POST", "file-fetches", { url: "https://example.com/a", dest: "/sdcard/a" }], ["urlInstall", "adbPassthrough"], "Downloading a file to the phone is not supported on this phone.", undefined],
];
for (const [name, call, runnerHas, message, fix] of REFUSED) {
  test(`132-A1, A2: ${name}: names the action, and gives another way only if this caller can use it`, async () => {
    const { status, body } = await setup(health(runnerHas)).call(call);
    const got = body.fix as { method: string; path: string; body: Record<string, unknown> } | undefined;
    if (got && "key" in got.body) { assert.match(String(got.body.key), /^[0-9a-f-]{36}$/); got.body.key = ""; }
    assert.deepEqual({ status, ...body }, { status: 422, error: "unsupported_action", message, ...(fix ? { fix } : {}) });
    assert.deepEqual(parsePhoneError(body), { error: "unsupported_action", message }, "132-A4");
    if (got) assert.ok(V1_ROUTES.includes(`${got.method} ${got.path.split("?")[0].replace("/p1/", "/{id}/")}`), `${got.path} is a real route`);

    // The dashboard has no adb and no API calls: it gets no fix, and no advice about adb.
    const panel = (await setup(health(runnerHas), { authKind: "session" }).call(call)).body;
    assert.equal(panel.fix, undefined);
    assert.doesNotMatch(String(panel.message), /adb/);
    // Refused for another reason: no advice at all.
    for (const other of [health(runnerHas, OLD), () => new Response("", { status: 502 })]) {
      const reply = (await setup(other).call(call)).body;
      assert.equal(reply.fix, undefined);
      assert.doesNotMatch(String(reply.message), /instead|adb \(/);
    }
  });
}

test("132-A2: a caller without the right to install gets its own error and no suggestion", async () => {
  for (const [options, status, error] of [[{ signedIn: false }, 401, "unauthorized"], [{ owned: false }, 404, "not_found"]] as const) {
    const reply = await setup(health(["urlInstall"]), options).call(["POST", "app-installs", upload]);
    assert.deepEqual([reply.status, reply.body.error], [status, error]);
    assert.doesNotMatch(JSON.stringify(reply.body), /HTTPS link instead|fix/);
  }
});

test("132-A3: an agent that follows fix does not loop on apps/update", async () => {
  const { call, state, count } = setup(health([...EVERY].filter(name => name !== "apkUpload"), OLD));
  const help = (body: Record<string, unknown>, status: number) => addAgentHelp(body, { status, pathname: "/v1/phones/p1/app-installs", headers: new Headers({ authorization: "Bearer k" }), baseUrl: "https://emuly.test", retryAfter: null });
  const first = await call(["POST", "app-installs", upload]);
  assert.equal((help(first.body, first.status).fix as { path: string }).path, "/v1/phones/p1/apps/update");
  // The update gives the current runner, which still has no upload.
  state.answer = health(EVERY.filter(name => name !== "apkUpload"));
  const second = await call(["POST", "app-installs", upload]);
  const helped = help(second.body, second.status);
  assert.equal(helped.error, "unsupported_action");
  assert.equal(String(helped.docs).split("#")[1], "unsupported_action");
  assert.doesNotMatch(JSON.stringify(helped), /apps\/update/);
  const { method, path, body } = helped.fix as { method: string; path: string; body: Record<string, unknown> };
  assert.equal((await call([method, path.split("/p1/")[1], body])).status, 400, "a placeholder never installs a wrong file");
  assert.equal(count.runner, 0);
  assert.equal((await call([method, path.split("/p1/")[1], { ...body, url: link.url }])).status, 202, "the suggested way works");
  const none = await setup(health([])).call(["POST", "app-installs", upload]);
  assert.equal(help(none.body, none.status).fix, undefined);
});
