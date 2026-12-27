import assert from "node:assert/strict";
import { test } from "node:test";
import { update } from "./pr-intake.mjs";

function fixture() {
  const pr = { user: { login: "contributor" }, state: "open", labels: [{ name: "bug" }], body: "Fixes #136, Refs #145" };
  const comments = [], timeline = [], labels = [];
  pr.requested_reviewers = [];
  function request(path, data, method) {
    if (path === "pulls/42" && method === "PATCH") {
      pr.state = data.state;
      return;
    }
    if (path === "pulls/42/requested_reviewers" && method === "POST") {
      pr.requested_reviewers.push(...data.reviewers.map(login => ({ login })));
      return;
    }
    if (path === "labels?per_page=100") return [labels];
    if (path === "labels" && method === "POST") return labels.push(data);
    if (path === "pulls/42") return pr;
    if (path === "issues/42/comments?per_page=100") return [[], comments];
    if (path === "issues/42/timeline?per_page=100") return [[], timeline];
    if (path === "issues/42/comments" && method === "POST") {
      comments.push({ user: { login: "github-actions[bot]" }, body: data.body });
    } else if (path === "issues/42/labels" && method === "POST") {
      pr.labels.push(...data.labels.map(name => ({ name })));
    } else if (path.startsWith("issues/42/labels/") && method === "DELETE") {
      pr.labels = pr.labels.filter(label => label.name !== decodeURIComponent(path.split("/").at(-1)));
    } else assert.fail(path);
  }
  const run = action => update(action ? { action, pull_request: { number: 42 } }
    : { action: "completed", workflow_run: { display_title: "Review PR 42" } }, request);
  const command = (body, login = "codewarnab", type = "User") => update({
    action: "created", issue: { number: 42, pull_request: {} }, comment: { body, user: { login, type } },
  }, request);
  return { pr, comments, timeline, run, command, labels: () => pr.labels.map(l => l.name) };
}

test("one reminder, including linked issues, and no author label on opening", () => {
  const f = fixture();
  f.run("opened");
  f.run("opened");
  assert.equal(f.comments.length, 1);
  assert.match(f.comments[0].body, /#136, #145/);
  assert.deepEqual(f.labels(), ["bug", "waiting on maintainer"]);
});

test("draft gets a generic reminder and joins the queue only when ready", () => {
  const f = fixture();
  f.pr.draft = true;
  f.pr.body = null;
  f.run("opened");
  assert.match(f.comments[0].body, /for your change/);
  assert.deepEqual(f.labels(), ["bug"]);
  f.pr.draft = false;
  f.run("ready_for_review");
  assert.deepEqual(f.labels(), ["bug", "waiting on maintainer"]);
});

test("only maintainer decisions switch labels, preserving unrelated labels", () => {
  const f = fixture();
  const owner = { login: "codewarnab" };
  f.run("opened");
  f.timeline.push({ event: "reviewed", user: f.pr.user, state: "changes_requested" });
  f.run();
  assert.deepEqual(f.labels(), ["bug", "waiting on maintainer"]);
  f.timeline.push({ event: "reviewed", user: owner, state: "changes_requested" });
  f.run();
  assert.deepEqual(f.labels(), ["bug", "waiting on author"]);
  f.timeline.push({ event: "review_requested", requested_reviewer: owner });
  f.run("review_requested");
  assert.deepEqual(f.labels(), ["bug", "waiting on maintainer"]);
  f.timeline.push({ event: "reviewed", user: owner, state: "approved" });
  f.run();
  assert.deepEqual(f.labels(), ["bug", "approved"]);
  assert.equal(f.comments.length, 1);
});

test("owner and closed PRs are untouched", () => {
  const f = fixture();
  f.pr.user.login = "codewarnab";
  f.command("/close incomplete");
  assert.equal(f.pr.state, "open");
  f.run("opened");
  f.pr.user.login = "contributor";
  f.pr.state = "closed";
  f.run();
  assert.deepEqual(f.labels(), ["bug"]);
  assert.equal(f.comments.length, 0);
});

test("maintainer hands off, author flags a blocker and requests review once", () => {
  const f = fixture();
  f.run("opened");
  f.command("/waiting");
  assert.deepEqual(f.labels(), ["bug", "waiting on author"]);
  f.command("/blocked", "contributor");
  assert.deepEqual(f.labels(), ["bug", "needs decision"]);
  f.command("/ready", "contributor");
  f.command("/ready", "contributor");
  assert.deepEqual(f.labels(), ["bug", "waiting on maintainer"]);
  assert.deepEqual(f.pr.requested_reviewers, [{ login: "codewarnab" }]);
});

test("hold survives handoffs and prevents ready until maintainer lifts it", () => {
  const f = fixture();
  f.command("/hold");
  f.command("/hold");
  f.command("/waiting");
  f.command("/unhold", "contributor");
  f.command("/ready", "contributor");
  assert.deepEqual(f.labels(), ["bug", "on hold", "waiting on author"]);
  assert.deepEqual(f.pr.requested_reviewers, []);
  f.command("/unhold");
  f.pr.draft = true;
  f.command("/ready");
  assert.deepEqual(f.pr.requested_reviewers, []);
  f.pr.draft = false;
  f.command("/ready");
  assert.deepEqual(f.labels(), ["bug", "waiting on maintainer"]);
});

test("only a standalone maintainer command closes a PR and explains why", () => {
  const f = fixture();
  f.command("/waiting");
  f.command("/hold");
  for (const login of ["contributor", "stranger"]) {
    for (const body of ["/waiting", "/hold", "/close incomplete"]) f.command(body, login);
  }
  f.command("/blocked", "stranger");
  f.command("/close incomplete", "codewarnab", "Bot");
  for (const body of ["> /close incomplete", "/close incomplete\nmore", "`/close incomplete`"]) f.command(body);
  assert.equal(f.pr.state, "open");
  assert.deepEqual(f.labels(), ["bug", "waiting on author", "on hold"]);
  f.command("/close incomplete");
  f.command("/close incomplete");
  assert.equal(f.pr.state, "closed");
  assert.equal(f.comments.length, 1);
  assert.match(f.comments[0].body, /reopen/);
  assert.deepEqual(f.labels(), ["bug"]);
});

test("ordinary issues and edits never trigger commands", () => {
  const comment = { body: "/close incomplete", user: { login: "codewarnab", type: "User" } };
  update({ action: "created", comment, issue: { number: 42 } }, assert.fail);
  update({ action: "edited", comment, issue: { number: 42, pull_request: {} } }, assert.fail);
});

test("a delayed review signal respects a more recent manual handoff", () => {
  const f = fixture();
  f.timeline.push({ event: "reviewed", user: { login: "codewarnab" }, state: "approved" });
  f.command("/waiting");
  f.timeline.push({ event: "labeled", actor: { login: "github-actions[bot]" }, label: { name: "waiting on author" } });
  f.run();
  assert.deepEqual(f.labels(), ["bug", "waiting on author"]);
});
