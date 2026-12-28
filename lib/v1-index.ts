import { createHash } from "node:crypto";
import { findRoute, routeKey, V1_API_SPEC, type Field, type RouteSpec } from "./v1-api-spec.ts";
import { nearRoutes } from "./v1-routes.ts";

/** See docs/api-discovery-plan.md. Both replies are static per deploy: no database, no runner. */

const SKILL = "/.well-known/skills/emuly-playbook";
const trim = (baseUrl: string) => baseUrl.replace(/\/$/, "");
const docsUrl = (baseUrl: string, page?: string) => page ? `${trim(baseUrl)}${SKILL}/${page}` : undefined;

/** Pure: the short index. One line per route, so it costs an agent few tokens. */
export function indexBody(baseUrl: string) {
  return {
    name: "Emuly API",
    base_url: trim(baseUrl),
    auth: "Authorization: Bearer <EMULY_KEY>. Routes marked (no auth) need none.",
    detail: "GET /v1?route=<METHOD /path> gives one route in full, for example GET /v1?route=POST%20/v1/phones/{id}/adb",
    openapi: `${trim(baseUrl)}/v1/openapi.json`,
    skill: `${trim(baseUrl)}${SKILL}/SKILL.md`,
    start: "GET /v1/phones, then POST /v1/phones/{id}/start, GET /v1/phones/{id}?wait_for=ready, GET /v1/phones/{id}/screenshot",
    errors: "Each error has error, message, and often fix (the next call) and docs.",
    routes: V1_API_SPEC.map(route => `${routeKey(route)}${route.auth === "none" ? " (no auth)" : ""}: ${route.summary}`),
  };
}

/** Pure: one route in full. */
export function routeBody(route: RouteSpec, baseUrl: string) {
  return {
    route: routeKey(route), summary: route.summary,
    auth: route.auth === "key" ? "Authorization: Bearer <EMULY_KEY>" : route.auth === "ticket" ? "ticket query parameter" : "none",
    ...(route.query ? { query: route.query } : {}),
    ...(route.body ? { body: route.body, content_type: route.consumes ?? "application/json" } : route.consumes ? { content_type: route.consumes } : {}),
    ...(route.example ? { example: route.example } : {}),
    ...(route.reply ? { reply: route.reply } : {}),
    ...(route.produces ? { produces: route.produces } : {}),
    ...(route.errors ? { errors: route.errors } : {}),
    ...(route.docs ? { docs: docsUrl(baseUrl, route.docs) } : {}),
  };
}

/** Pure: the 404 for `?route=` with no match. */
export function unknownIndexRoute(asked: string) {
  const path = asked.trim().split(/\s+/).find(part => part.startsWith("/")) ?? asked;
  return { error: "not_found", message: `No route "${asked}". Send ?route=<METHOD /path>, for example ?route=GET /v1/phones. The nearest routes are in near.`,
    field: "route", near: nearRoutes(path), index: "/v1" };
}

function schemaOf(field: Field) {
  const one = (type: string) => (type === "array" ? { type, items: {} } : { type });
  const schema: Record<string, unknown> = typeof field.type === "string" ? one(field.type) : { oneOf: field.type.map(one) };
  if (field.values) schema.enum = field.values;
  if (field.note) schema.description = field.note;
  return schema;
}

/** `/recording/{start|stop}` becomes `/recording/{action}` with an enum. Other `{name}` stay. */
function openApiPath(path: string) {
  const params: { name: string; values?: string[] }[] = [];
  const out = path.split("/").map(part => {
    if (!part.startsWith("{")) return part;
    const inner = part.slice(1, -1);
    if (!inner.includes("|")) { params.push({ name: inner }); return part; }
    params.push({ name: "action", values: inner.split("|") });
    return "{action}";
  }).join("/");
  return { path: out, params };
}

/** Pure: the OpenAPI 3.1 file. */
export function openApiDocument(baseUrl: string) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const route of V1_API_SPEC) {
    const { path, params } = openApiPath(route.path);
    const parameters = [
      ...params.map(p => ({ name: p.name, in: "path", required: true, schema: p.values ? { type: "string", enum: p.values } : { type: "string" } })),
      ...(route.query ?? []).map(field => ({ name: field.name, in: "query", required: !!field.required, schema: schemaOf(field) })),
    ];
    const jsonBody = route.body && !route.consumes;
    const operation: Record<string, unknown> = {
      operationId: `${route.method.toLowerCase()}${path.replace(/[{}]/g, "").split(/[/-]/).map(w => w ? w[0].toUpperCase() + w.slice(1) : "").join("")}`,
      summary: route.summary,
      ...(route.docs ? { externalDocs: { url: docsUrl(baseUrl, route.docs) } } : {}),
      ...(parameters.length ? { parameters } : {}),
      ...(route.auth === "key" ? {} : { security: [] }),
      ...(jsonBody ? { requestBody: { required: route.body!.some(f => f.required), content: { "application/json": {
        schema: { type: "object", properties: Object.fromEntries(route.body!.map(f => [f.name, schemaOf(f)])),
          ...(route.body!.some(f => f.required) ? { required: route.body!.filter(f => f.required).map(f => f.name) } : {}) },
        ...(route.example ? { example: route.example } : {}) } } } }
        : route.consumes ? { requestBody: { content: { [route.consumes]: { schema: { type: "string", format: "binary" } } } } } : {}),
      responses: {
        "200": route.produces
          ? { description: "OK", content: Object.fromEntries([route.produces, ...route.alsoProduces ?? []].map(type =>
            [type, { schema: { type: "string", format: "binary" } }])) }
          : { description: "OK", content: { "application/json": { schema: { type: "object" }, ...(route.reply ? { example: route.reply } : {}) } } },
        default: { $ref: "#/components/responses/Error" },
      },
    };
    (paths[path] ??= {})[route.method.toLowerCase()] = operation;
  }
  return {
    openapi: "3.1.0",
    info: { title: "Emuly API", version: "1", description: "Android phones in your GitHub Codespaces. Short index: GET /v1." },
    servers: [{ url: trim(baseUrl) }],
    security: [{ bearer: [] }],
    externalDocs: { url: `${trim(baseUrl)}${SKILL}/SKILL.md` },
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer", description: "An Emuly agent key." } },
      schemas: { Error: { type: "object", required: ["error", "message"], properties: {
        error: { type: "string", description: "A stable code." }, message: { type: "string" },
        fix: { type: "object", description: "The next call to make." }, docs: { type: "string" },
        field: { type: "string" }, retry_after: { type: "number" } } } },
      responses: { Error: { description: "An error", content: { "application/json": { schema: { $ref: "#/components/schemas/Error" } } } } },
    },
    paths,
  };
}

const HEADERS = { "content-type": "application/json; charset=utf-8", "cache-control": "public, max-age=300" };
const cache = new Map<string, { text: string; etag: string }>();

/** One built body per key and base URL, with its ETag. */
function cached(key: string, build: () => unknown) {
  let hit = cache.get(key);
  if (!hit) {
    const text = JSON.stringify(build());
    hit = { text, etag: `"${createHash("sha256").update(text).digest("base64url").slice(0, 22)}"` };
    cache.set(key, hit);
  }
  return hit;
}

function reply(request: Request, hit: { text: string; etag: string }) {
  const headers = { ...HEADERS, etag: hit.etag };
  const sent = request.headers.get("if-none-match") ?? "";
  if (sent.split(",").map(tag => tag.trim().replace(/^W\//, "")).includes(hit.etag)) return new Response(null, { status: 304, headers });
  return new Response(hit.text, { status: 200, headers });
}

/** GET /v1 and GET /v1?route=. */
export function indexResponse(request: Request, baseUrl: string): Response {
  const asked = new URL(request.url).searchParams.get("route");
  if (asked === null) return reply(request, cached(`index ${baseUrl}`, () => indexBody(baseUrl)));
  const route = findRoute(asked);
  if (!route) return Response.json(unknownIndexRoute(asked), { status: 404, headers: { "cache-control": "no-store" } });
  return reply(request, cached(`route ${routeKey(route)} ${baseUrl}`, () => routeBody(route, baseUrl)));
}

/** GET /v1/openapi.json. */
export const openApiResponse = (request: Request, baseUrl: string) =>
  reply(request, cached(`openapi ${baseUrl}`, () => openApiDocument(baseUrl)));
