// The cryptography watch finds the post it was written for, lists nothing
// twice, refuses a feed it cannot read, and carries no mention into an issue.
//   node --test scripts/test-watch-cryptography.mjs

import assert from "node:assert/strict";
import { test } from "node:test";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { alertsFor, feedItems, unseen } from "./watch-cryptography.mjs";

const URL_BN254 = "https://blog.ethereum.org/2026/12/06/bn254-security-warning";
const FEED = `<rss><channel><item>
  <title><![CDATA[A security warning about the BN254 curve]]></title>
  <link>${URL_BN254}</link><pubDate>Sun, 06 Dec 2026 00:00:00 GMT</pubDate>
</item><item>
  <title>An older post</title><link>https://blog.ethereum.org/old</link>
  <pubDate>Thu, 01 Oct 2026 00:00:00 GMT</pubDate>
</item></channel></rss>`;
const SINCE = new Date("2026-11-19T00:00:00Z");

test("the BN254 warning is found, and the older post is not", () => {
    assert.deepEqual(unseen(feedItems(FEED), SINCE, []).map((i) => i.url), [URL_BN254]);
});

test("an item an earlier issue lists is not listed again", () => {
    const [alert] = alertsFor(unseen(feedItems(FEED), SINCE, []), new Date("2026-12-07T06:00:00Z"));
    assert.equal(alert.title, "Cryptography: 1 item to read, 2026-12-07");
    assert.deepEqual(unseen(feedItems(FEED), SINCE, [alert.body]), []);
});

test("an address that only begins like a listed one is still listed", () => {
    assert.equal(unseen(feedItems(FEED), SINCE, [`<${URL_BN254}-2>`]).length, 1);
});

test("nothing new raises nothing", () => assert.deepEqual(alertsFor([], new Date()), []));

test("a feed with no post, or with a post missing its date, is refused", () => {
    assert.throws(() => feedItems("<html>moved</html>"), /holds no post/);
    assert.throws(() => feedItems("<item><title>t</title><link>https://x.test</link></item>"), /cannot be read/);
});

test("a title can mention no one", () => {
    const item = { from: "a/b release", title: "thanks @someone [x](https://evil.test)", url: "https://x.test/1", date: SINCE };
    assert.doesNotMatch(alertsFor([item], SINCE)[0].body, /@|\[x\]/);
});

test("a failure that quotes an address prints its scheme and host alone", () => {
    // The seen file is read before any source is, so no network is asked.
    const script = fileURLToPath(new URL("./watch-cryptography.mjs", import.meta.url));
    const run = spawnSync("node", [script, "--out", "unused.json", "--seen", "https://provider.invalid/v2/SECRET"], { encoding: "utf8" });
    assert.equal(run.status, 1);
    assert.match(run.stderr, /watch-cryptography: .*https:\/\/provider\.invalid'/);
    assert.doesNotMatch(run.stderr, /SECRET/);
});
