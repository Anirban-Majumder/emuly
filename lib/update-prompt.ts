import { CLI_PATH } from "./agent-help.ts";

// One prompt that updates the agent's emuly-playbook skill and the emuly CLI.
// Used by the changelog card and the console's update tab (components/shell/update-edge.tsx).
// TODO(skills.sh): switch this install line to `npx skills add codewarnab/emuly` so installs count toward the skills.sh listing (needs a careful update; the URL install also drives skill updates).
export const UPDATE_PROMPT = `Install or update the Emuly skill and CLI to the newest version (source: https://github.com/codewarnab/emuly).

1. Run: npx skills add https://emuly.xyz -g -a <your agent id> -y. This installs the emuly-playbook skill, or updates it if you have it. Without Node, download https://emuly.xyz/.well-known/skills/emuly-playbook/ into your skills folder.
2. Run node ${CLI_PATH} --version once, so the CLI updates itself. If emuly is not set up, follow the setup prompt on https://emuly.xyz/.
3. Read the new SKILL.md and tell me the old and new versions in one line.`;
