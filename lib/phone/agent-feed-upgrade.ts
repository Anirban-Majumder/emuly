import { WebSocketServer } from "ws";
import { STATUS_CODES, type IncomingMessage } from "node:http";
import type { Duplex } from "node:stream";
import { agentUser } from "../auth/agent-user.ts";
import { runnerFeedQuery } from "./agent-stream-api.ts";
import { FEED_CLIENT_MAX_PAYLOAD, FeedRefused, openFeed } from "./stream-relay.ts";

let feeds: WebSocketServer | undefined;

/**
 * Node server: bin/server.mjs hands the upgrade for /v1/phones/<id>/stream to this function.
 * Next route handlers cannot upgrade a socket outside Vercel, so app/v1/phones/[id]/stream
 * serves Vercel only. Same rules as there: a Bearer agent key, then the shared feed pipe.
 */
export async function handleAgentFeedUpgrade(req: IncomingMessage, socket: Duplex, head: Buffer, phoneId: string, query: URLSearchParams) {
  // Attach the error listener before the first await: a reset during the lookup must not crash the server.
  socket.on("error", () => socket.destroy());
  const user = await agentUser(req.headers.authorization ?? null).catch(() => null);
  if (!user) return void socket.end("HTTP/1.1 401 Unauthorized\r\nConnection: close\r\n\r\n");
  let feed: Awaited<ReturnType<typeof openFeed>>;
  try { feed = await openFeed({ userId: user.id, id: phoneId, query: runnerFeedQuery(query), needs: ["live_feed"] }); }
  catch (error) {
    if (error instanceof FeedRefused) {
      const { status, body } = error.refusal, text = JSON.stringify(body);
      return void socket.end(`HTTP/1.1 ${status} ${STATUS_CODES[status]}\r\nContent-Type: application/json\r\nContent-Length: ${Buffer.byteLength(text)}\r\nConnection: close\r\n\r\n${text}`);
    }
    return void socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
  }
  if (socket.destroyed) return feed.cancel();
  feeds ??= new WebSocketServer({ noServer: true, maxPayload: FEED_CLIENT_MAX_PAYLOAD, perMessageDeflate: false });
  feeds.handleUpgrade(req, socket, head, client => feed.attach(client));
}
