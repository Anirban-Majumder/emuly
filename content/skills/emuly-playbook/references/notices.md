# Notices in Emuly replies

> Read this file only if a reply has `skill_update`, or the `GET /v1/phones` reply has `update` or `network_hint`. If not, stop reading now, and do not read the
> other files in this folder.

Read this only when a reply has a `skill_update` field, the `GET /v1/phones` reply has
an `update` or `network_hint` field, or when a call returns `runner_update_required`.

## The skill and the CLI update themselves

- **Skill.** If any `/v1` reply has a `skill_update` field, this server has a newer skill.
  Ask the user to approve the update. Do not stop the task to ask.
  1. Ask in your final reply for the task. If the user asks you something before the task ends,
     ask then. Ask only once in a chat, in one line, with the command, for example:
     "A newer Emuly skill is ready. Update it with `npx skills add <url> -g -a <your agent id> -y`?"
     Use `with_node`, else describe the steps in `without_node`. Put in your own agent id and skills folder.
  2. If the user approves, run it the same way you installed the skill. Then read the new SKILL.md
     and continue with it. If the user says no or does not answer, continue with this copy.
  3. After an update, send the new version in `X-Emuly-Skill` from the next call (set the header again).
  4. If the update fails, say so in one line. Do not try again in this chat.
- **CLI.** `emuly.mjs` updates itself from the server. It prints one line on stderr when it
  did. Do nothing, and do not tell the user. If it prints a `curl` command, run that command
  once.
- **Phone runner.** An error `runner_update_required` means the phone has an old runner.
  Send `POST /v1/phones/<id>/apps/update` and repeat it until it returns `{"status":"ready"}`, then retry.
  The error message says the same. If the update fails, stop the phone and start it again.
  `unsupported_action` is different: the runner is current, so do not update it.

## A newer Emuly server (self-hosted Emuly only)

`GET /v1/phones` can include an `update` field. It appears only when a newer Emuly is on
GitHub and the user did not say no to it yet. Handle it like this:

1. Finish the user's task first. Then ask once, in one line:
   "A newer Emuly (`<latest>`) is out. Update it now?"
2. If the user says yes, pull the latest code from GitHub, rebuild, and restart.
   Follow `docs/SELF-HOST.md` in the local clone. Then update this skill the same way you installed it.
3. If the user says no, later, or does not answer, send `POST <dismiss>` with the key.
   This stops the question in every chat until a newer version comes out.
4. Never ask twice in one chat. Never update without a yes.

## A slow network for video

`GET /v1/phones` can include a `network_hint` field. It appears when the user's browser saw
their network block the fast video path (`code: "direct_port_blocked"`). The phone still works.
Finish the user's task first. Then tell the user once in a chat, in simple words:

1. One line from `message`: what is wrong.
2. The `fix` steps, as a short numbered list.
3. One line "Sources:" with the `sources` links. Always give the links. Do not change them.

Example:
"Your network seems to block app.github.dev, so the phone video is a little slower.
1. Set your DNS to 1.1.1.1 or 8.8.8.8. 2. Or turn on Secure DNS in your browser.
Sources: [GitHub](https://docs.github.com/...) · [Cloudflare](https://developers.cloudflare.com/1.1.1.1/setup/)"

Do not change the user's DNS or network settings yourself. Only tell the user.

