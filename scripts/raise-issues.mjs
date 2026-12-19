#!/usr/bin/env node
// Turns a list of alerts into GitHub issues, one per title. The one copy for
// every watcher (.github/workflows/monitor.yml, cryptography-watch.yml).
//
//   node scripts/raise-issues.mjs --file <alerts.json> --label <name> --about <label description>
//
// The file holds [{ severity, key, title, body }]. An alert whose title is
// already an open issue under the label gets a comment, not a second issue.
// Each new issue is assigned to the maintainer, so GitHub's own e-mail is the
// alert. Reads GH_TOKEN (through `gh`), REPO, ASSIGNEE and RUN_URL.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import { parseArgs } from "node:util";

const { values } = parseArgs({
    options: { file: { type: "string" }, label: { type: "string" }, about: { type: "string" } },
});
const { REPO, ASSIGNEE, RUN_URL } = process.env;
for (const [name, value] of Object.entries({ ...values, REPO, ASSIGNEE, RUN_URL })) {
    if (!value) throw new Error(`raise-issues: ${name} is not set`);
}
const { file, label, about } = values;
if (!file || !label || !about) throw new Error("raise-issues: --file, --label and --about are all needed");

const gh = (...args) => execFileSync("gh", [...args, "-R", REPO], { encoding: "utf8" });

const alerts = JSON.parse(fs.readFileSync(file, "utf8"));
if (alerts.length === 0) {
    console.log("no alert");
} else {
    gh("label", "create", label, "--color", "B60205", "--description", about, "--force");
    const open = JSON.parse(gh("issue", "list", "--label", label, "--state", "open", "--limit", "200", "--json", "number,title"));
    const byTitle = new Map(open.map((issue) => [issue.title, issue.number]));
    for (const { severity, key, title, body } of alerts) {
        const text = `**${severity}** · key \`${key}\`\n\n${body}\n\nRun: ${RUN_URL}`;
        const number = byTitle.get(title);
        if (number !== undefined) {
            gh("issue", "comment", String(number), "--body", `Seen again.\n\n${text}`);
            console.log(`commented #${number}: ${title}`);
        } else {
            const url = gh("issue", "create", "--title", title, "--body", text, "--label", label, "--assignee", ASSIGNEE);
            console.log(`opened ${url.trim()}: ${title}`);
        }
    }
}
