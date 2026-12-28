import { type UiRead } from "./ui-read.ts";
type RunnerRequest = (userId: number, id: string, path: "/screenshot" | "/ui" | "/talkback", init: Record<string, unknown> | undefined,
  query: Record<string, string> | undefined, codespaceName?: string, read?: UiRead) => Promise<Response>;

/** Screenshot and ui reads, and TalkBack steps. The handlers pass the codespace of the phone row they just checked, so the runner does not read it again. */
export function runnerReads(request: RunnerRequest) {
  return {
    screenshot: (userId: number, id: string, scale?: number, codespaceName?: string, format?: "webp") => {
      const query = { ...(scale === undefined ? {} : { scale: String(scale) }), ...(format ? { format } : {}) };
      return request(userId, id, "/screenshot", undefined, Object.keys(query).length ? query : undefined, codespaceName);
    },
    ui: (userId: number, id: string, all?: boolean, codespaceName?: string, read?: UiRead) =>
      request(userId, id, "/ui", undefined, all ? { all: "1" } : undefined, codespaceName, read),
    talkback: (userId: number, id: string, body: Record<string, unknown>, codespaceName?: string) =>
      request(userId, id, "/talkback", body, undefined, codespaceName),
  };
}
