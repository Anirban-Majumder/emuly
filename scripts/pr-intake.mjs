import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const repo = "codewarnab/emuly";
const owner = "codewarnab";
const marker = "<!-- emuly-evidence-reminder -->";
const maintainer = "waiting on maintainer";
const author = "waiting on author";
const decision = "needs decision";
const hold = "on hold";
const statuses = [maintainer, author, decision, "approved"];
const commands = ["/waiting", "/ready", "/blocked", "/hold", "/unhold", "/close incomplete"];

function api(path, body, method = "GET") {
  const args = ["api", `repos/${repo}/${path}`, "--method", method];
  if (body) args.push("--input", "-");
  else if (method === "GET" && path.endsWith("?per_page=100")) args.push("--paginate", "--slurp");
  const result = execFileSync("gh", args, { input: JSON.stringify(body), encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
  return result && JSON.parse(result);
}

function reminder(body) {
  const ids = new Set();
  for (const match of body.matchAll(/\b(?:fix(?:es|ed)?|clos(?:e|es|ed)|resolv(?:e|es|ed)|refs?)\s*:?\s*(?:codewarnab\/emuly#|#|https:\/\/github\.com\/codewarnab\/emuly\/issues\/)(\d+)\b/gi)) {
    ids.add(`#${match[1]}`);
  }
  const target = ids.size ? ` for ${[...ids].join(", ")}` : " for your change";
  const base = `https://github.com/${repo}/blob/main`;
  return `${marker}
Thanks for contributing to Emuly!

Have you completed **all the evidence requirements**${target}, including any requested independent reviews and verification steps?

Please double-check before requesting maintainer review. If you're using an AI agent, ask it to follow [AGENTS.md](${base}/AGENTS.md) and the [verification guide](${base}/docs/contributor-verification.md).`;
}

function reviewStatus(timeline) {
  let status = maintainer;
  for (const item of timeline) {
    // Respect manual handoffs until a newer review or request supersedes them.
    if (item.event === "labeled" && [author, decision].includes(item.label?.name) &&
        [owner, "github-actions[bot]"].includes(item.actor?.login)) status = item.label.name;
    if (item.event === "review_requested" && item.requested_reviewer?.login === owner) status = maintainer;
    if (item.event !== "reviewed" || item.user?.login !== owner) continue;
    if (item.state === "changes_requested") status = author;
    if (item.state === "approved") status = "approved";
  }
  return status;
}

function addLabel(issue, name, request) {
  if (name === hold || name === decision) {
    const labels = request("labels?per_page=100").flat();
    if (!labels.some(label => label.name === name)) {
      request("labels", { name, color: name === hold ? "B60205" : "8250DF" }, "POST");
    }
  }
  request(`${issue}/labels`, { labels: [name] }, "POST");
}

function runCommand(command, pr, number, request) {
  const issue = `issues/${number}`;
  const held = pr.labels.some(label => label.name === hold);
  if (command === "/hold" && !held) addLabel(issue, hold, request);
  if (command === "/unhold" && held) request(`${issue}/labels/on%20hold`, null, "DELETE");
  if (command === "/waiting") return author;
  if (command === "/blocked") return decision;
  if (command === "/ready" && !pr.draft && !held) {
    if (!pr.requested_reviewers.some(user => user.login === owner)) {
      request(`pulls/${number}/requested_reviewers`, { reviewers: [owner] }, "POST");
    }
    return maintainer;
  }
  if (command === "/close incomplete") {
    request(`${issue}/comments`, {
      body: "Thanks for contributing. This PR is being closed because the requested work or evidence is incomplete. Please review the linked issue and feedback. Once the remaining items are complete, you can reopen this PR or submit a follow-up.",
    }, "POST");
    request(`pulls/${number}`, { state: "closed" }, "PATCH");
    return null;
  }
}

export function update(event, request = api) {
  // The signal supplies only a number. Read the author and decisions from GitHub.
  const comment = event.comment;
  const command = comment?.body.trimEnd();
  if (comment && (event.action !== "created" || !event.issue?.pull_request ||
      comment.user.type !== "User" || !commands.includes(command))) return;
  const number = comment ? event.issue.number :
    event.pull_request?.number ?? /^Review PR (\d+)$/.exec(event.workflow_run?.display_title)?.[1];
  if (!number || !/^\d+$/.test(number)) return;
  const pr = request(`pulls/${number}`);
  if (pr.user.login === owner || pr.state !== "open") return;
  const issue = `issues/${number}`;
  if (event.action === "opened") {
    const comments = request(`${issue}/comments?per_page=100`).flat();
    if (!comments.some(c => c.user.login === "github-actions[bot]" && c.body.includes(marker))) {
      request(`${issue}/comments`, { body: reminder(pr.body ?? "") }, "POST");
    }
  }

  let next;
  if (comment) {
    if (comment.user.login !== owner &&
        (comment.user.login !== pr.user.login || !["/ready", "/blocked"].includes(command))) return;
    next = runCommand(command, pr, number, request);
    if (next === undefined) return;
  } else {
    next = pr.draft ? null : reviewStatus(request(`${issue}/timeline?per_page=100`).flat());
  }
  const labels = pr.labels.map(label => label.name);
  if (next && !labels.includes(next)) addLabel(issue, next, request);
  for (const label of command === "/close incomplete" ? [...statuses, hold] : statuses) {
    if (label !== next && labels.includes(label)) request(`${issue}/labels/${encodeURIComponent(label)}`, null, "DELETE");
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  update(JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")));
}
