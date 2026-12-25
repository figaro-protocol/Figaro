/**
 * The headers of a read of GitHub's REST API: its JSON media type, and the
 * token of the environment when one is set, which raises the rate limit.
 */
export function githubHeaders() {
    const headers = { Accept: "application/vnd.github+json" };
    if (process.env.GITHUB_TOKEN) headers.Authorization = `Bearer ${process.env.GITHUB_TOKEN}`;
    return headers;
}
