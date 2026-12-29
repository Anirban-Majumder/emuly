import { mkdtempSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "../data/async-database.ts";
import { leaseHeld } from "../data/coordination.ts";
import { openTestDatabase } from "../data/test-database.ts";
import { createGitHubClient, type Codespace } from "../github/github.ts";
import { createPhoneService } from "./phone-mutations.ts";

/**
 * Test support: the real phone service on a real database, with a fake GitHub, a fake clock and no
 * real waits. The watch loops park in `sleep`, so a phone moves only when a test tells it to.
 */
export const PHONE = "phone-aaaa";
export const CODESPACE = "space-aaaa";
export const START_TIME = Date.parse("2026-11-07T00:00:00.000Z");
export const at = (ms: number) => new Date(START_TIME + ms).toISOString();

type GitHubCall = "list" | "get" | "start" | "stop" | "create" | "delete" | "machines";
type ServiceOptions = Partial<Pick<Parameters<typeof createPhoneService>[0], "setup" | "runner" | "sleep">>;

const turn = () => new Promise(resolve => setImmediate(resolve));
/** Wait for background work by event loop turns, never by time. */
export async function until(done: () => unknown, what: string) {
  for (let turns = 0; turns < 5_000; turns++) {
    if (await done()) return;
    await turn();
  }
  throw new Error(`Timed out: ${what}`);
}

export function phoneServiceFixture(options: ServiceOptions = {}) {
  const directory = mkdtempSync(join(tmpdir(), "emuly-service-"));
  const file = join(directory, "test.db");
  const sqlite = openTestDatabase(file);
  const database = createClient({ url: pathToFileURL(file).href });
  sqlite.exec(`INSERT INTO users (id, github_id, login, token_cipher, token_scopes, created_at, last_seen_at)
    VALUES (1, 1, 'fixture', X'00', 'codespace', '2026-11-01', '2026-11-01')`);

  let now = START_TIME;
  /** What GitHub knows: codespace name to its state. */
  const codespaces = new Map<string, Partial<Codespace> & { state: string }>();
  const calls: GitHubCall[] = [];
  /** A test can replace the answer of one call. Undefined uses the normal answer. */
  const answers: Partial<Record<GitHubCall, () => Response | undefined | Promise<Response | undefined>>> = {};
  const view = (name: string) => ({ id: 41, name, machine: { name: "fixture-machine", cpus: 4 }, ...codespaces.get(name) });

  async function fetcher(url: string | URL | Request, init?: RequestInit) {
    const [, , kind, name = "", operation] = new URL(url instanceof Request ? url.url : url).pathname.split("/");
    const call: GitHubCall = kind !== "codespaces" ? "machines" : operation ? operation as "start" | "stop"
      : init?.method === "DELETE" ? "delete" : init?.method === "POST" ? "create" : name ? "get" : "list";
    calls.push(call);
    if (call === "create") {
      codespaces.set("space-created", { state: "Provisioning", display_name: JSON.parse(String(init?.body)).display_name });
    }
    const replaced = await answers[call]?.();
    if (replaced) return replaced;
    if (call === "machines") return Response.json({ machines: [{ name: "fixture-machine", cpus: 4 }] });
    if (call === "list") return Response.json({ codespaces: [...codespaces.keys()].map(view) });
    if (call === "create") return Response.json(view("space-created"));
    if (call === "start") codespaces.get(name)!.state = "Available";
    if (call === "stop" || call === "delete") return new Response(null, { status: 202 });
    return Response.json(view(name));
  }
  const github = createGitHubClient({ database, accessToken: async () => "synthetic", fetch: fetcher });
  /** A second service on the same database is a server with no shared memory. */
  const newService = (more: ServiceOptions = {}) => createPhoneService({ database, github, clock: () => now,
    userLockWaitMs: 0, sleep: () => new Promise<void>(() => {}), ...options, ...more });

  return {
    database, sqlite, codespaces, calls, answers, newService, service: newService(),
    now: () => now,
    advance: (ms: number) => { now += ms; },
    count: (call: GitHubCall) => calls.filter(item => item === call).length,
    /** Add a phone and its codespace. Columns replace the defaults of a stopped phone. */
    add(state: string, columns: Record<string, string | number | null> = {}, id = PHONE, codespace = CODESPACE) {
      codespaces.set(codespace, { state });
      const row = { id, user_id: 1, codespace_name: codespace, repo_full_name: "fixture/template", machine: "fixture-machine",
        state: "stopped", created_at: "2026-11-01", ...columns };
      sqlite.prepare(`INSERT INTO phones (${Object.keys(row).join(", ")}) VALUES (${Object.keys(row).map(() => "?").join(", ")})`)
        .run(...Object.values(row));
    },
    phone: (id = PHONE) => sqlite.prepare("SELECT * FROM phones WHERE id = ?").get(id)!,
    events: (id = PHONE) => sqlite.prepare("SELECT message FROM events WHERE phone_id = ? ORDER BY id").all(id).map(row => String(row.message)),
    /** Wait until background setup and boot work ends. Work that a test holds never settles. */
    async settled(id = PHONE) {
      let quiet = 0;
      await until(async () => {
        const working = await leaseHeld(database, `setup:${id}`) || await leaseHeld(database, `boot:${id}`);
        quiet = working ? 0 : quiet + 1;
        return quiet > 20;
      }, "background work to end");
    },
    async close() {
      database.close();
      sqlite.close();
      // Native SQLite statements can retain Windows file handles until collection.
      globalThis.gc?.();
      await rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    },
  };
}
