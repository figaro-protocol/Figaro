/**
 * repository — the one spelling of the public repository the code and the
 * release files are committed in, and of the links into it.
 */

/** The repository, as `owner/name` on GitHub. */
export const REPOSITORY = "figaro-protocol/Figaro";

/** The repository's page on GitHub. */
export const REPOSITORY_URL = `https://github.com/${REPOSITORY}`;

/** A file of the repository at `ref` (the main branch by default), as GitHub shows it. */
export function repositoryBlob(path: string, ref = "main"): string {
    return `${REPOSITORY_URL}/blob/${ref}/${path}`;
}

/** A directory of the repository on the main branch, as GitHub shows it. */
export function repositoryTree(path: string): string {
    return `${REPOSITORY_URL}/tree/main/${path}`;
}
