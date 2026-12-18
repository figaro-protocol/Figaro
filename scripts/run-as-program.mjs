// Whether a module was started as a program (`node <file>`) or imported by
// another. Both paths are read as real paths: node names a module by its real
// path, while the command line keeps a symlink, a relative path or a space as
// it was typed, so comparing the two as text makes a script that was started
// do nothing and exit 0. The one copy for every script of the repository;
// scripts/test-run-as-program.mjs holds it.

import fs from "node:fs";
import { fileURLToPath } from "node:url";

/** True when the module whose `import.meta.url` is `moduleUrl` is the program node started. */
export function isProgram(moduleUrl) {
    const started = process.argv[1];
    if (!started) return false;
    let real;
    try {
        real = fs.realpathSync(started);
    } catch (error) {
        // `node --test` and `node -` name no file here: nothing was started by path.
        if (error.code === "ENOENT") return false;
        throw error;
    }
    return real === fs.realpathSync(fileURLToPath(moduleUrl));
}
