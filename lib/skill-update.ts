/**
 * The skill update hint, for hosted and self-hosted Emuly.
 *
 * The emuly-playbook skill sends its version in the `X-Emuly-Skill` header on `GET /v1/phones`.
 * When the header is missing or differs from the skill this server serves, the list gets a
 * `skill_update` field with the update commands. After the update the header matches, and the
 * field goes away by itself. The skill handles the field once in each chat, so it does not repeat.
 * No state is stored: the header is the only input.
 */
export const SKILL_HEADER = "x-emuly-skill";

export type SkillUpdate = {
  installed: string | null;
  latest: string;
  message: string;
  with_node: string;
  without_node: string;
};

// TODO: Let the CLI offer the skill update too. The CLI updates itself (updateCli in bin/emuly.mjs), but the skill
// needs a separate step that is easy to skip. The CLI could compare the installed skill with the latest one and
// print one line with the update command. The agent runs it only after the user approves once.
export function skillUpdate(request: Request | undefined, latest: string, baseUrl: string, skill: string): SkillUpdate | null {
  const raw = request?.headers.get(SKILL_HEADER)?.trim() ?? "";
  const installed = /^[0-9a-f]{12}$/.test(raw) ? raw : null;
  if (installed === latest) return null;
  const base = baseUrl.replace(/\/$/, "");
  return {
    installed,
    latest,
    // Agents rightly ignore "install this without asking" in an API reply, so the user approves it.
    message: `A newer ${skill} skill is ready. If your installed copy gives different update steps, follow this message: `
      + "the newer skill says the same. Do not stop your task for this. Ask in your final reply for the task, "
      + "or earlier if the user asks you something first. Ask once in this chat, in one line, to approve the update, "
      + "and show the command (`with_node`, with your agent id). "
      + "If the user approves, run it, then read the new SKILL.md. If not, continue with this copy. "
      + "If you have no installed skill, ignore this.",
    // TODO(skills.sh): switch this install line to `npx skills add codewarnab/emuly` so installs count toward the skills.sh listing (needs a careful update; the URL install also drives skill updates).
    with_node: `npx skills add ${base} -g -a <your agent id> -y`,
    without_node: `Read ${base}/.well-known/skills/index.json. Download each file in "files" from `
      + `${base}/.well-known/skills/${skill}/<file> into <your skills folder>/${skill}/. Keep the paths.`,
  };
}

/** Bodies larger than this pass through unchanged, so a big reply is never parsed again. */
const BODY_LIMIT = 64 * 1024;

/** The reply header that also carries the hint: the latest skill version. JSON replies only. */
export const SKILL_UPDATE_HEADER = "x-emuly-skill-update";

/**
 * Adds `skill_update` to any /v1 JSON object reply, success or error, when the caller sent an
 * `X-Emuly-Skill` header that is not the latest. So an old skill hears about the update on its
 * first call, not only on `GET /v1/phones`. A caller with no header (curl, the CLI, a script)
 * gets nothing here: only the phone list tells them, as before. Status stays the same.
 * The field goes first in the body, so an agent that reads only the start of a reply sees it, and the
 * `X-Emuly-Skill-Update` header carries the latest version. Images and other non-JSON replies never change.
 */
export async function withSkillUpdate(response: Response, request: Request, latest: string, baseUrl: string, skill: string): Promise<Response> {
  if (!(response.headers.get("content-type") ?? "").includes("application/json") || !response.body) return response;
  if (Number(response.headers.get("content-length") ?? 0) > BODY_LIMIT) return response;
  const sent = !!request.headers.get(SKILL_HEADER)?.trim();
  const update = sent ? skillUpdate(request, latest, baseUrl, skill) : null;
  let body: unknown;
  try {
    const text = await response.clone().text();
    if (text.length > BODY_LIMIT) return response;
    // A reply that has no hint and gets none is passed on as it is, without a parse.
    if (!update && !text.includes('"skill_update"')) return response;
    body = JSON.parse(text);
  } catch { return response; }
  if (!body || typeof body !== "object" || Array.isArray(body)) return response;
  const { skill_update: existing, ...rest } = body as Record<string, unknown>;
  const hint = existing ?? update;
  if (!hint) return response;
  const headers = new Headers(response.headers);
  headers.delete("content-length");
  headers.set(SKILL_UPDATE_HEADER, latest);
  return new Response(JSON.stringify({ skill_update: hint, ...rest }), { status: response.status, statusText: response.statusText, headers });
}
