// Every file under a directory. The one recursive listing for the scripts
// that read a tree: each caller filters the paths and makes them relative as
// it needs.

import fs from "node:fs";
import path from "node:path";

/**
 * The path of every regular file under `dir`, each joined from `dir`, in the
 * order the directories list them. `enter(path, name)` is asked before a
 * directory is read, and false leaves it out. A link is neither followed nor
 * listed. A `dir` that does not exist throws: a caller for which a missing
 * tree is an empty one checks first.
 */
export function filesUnder(dir, enter = () => true) {
    const out = [];
    const go = (d) => {
        for (const e of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, e.name);
            if (e.isDirectory()) {
                if (enter(p, e.name)) go(p);
            } else if (e.isFile()) out.push(p);
        }
    };
    go(dir);
    return out;
}
