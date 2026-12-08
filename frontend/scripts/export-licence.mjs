// export-licence.mjs: copies the repository's LICENSE into the static export, so the
// site ships with its license beside it (OSPS-LE-03.02, docs/RELEASE_CHECKLISTS.md).
// The export directory is the one the other postbuild steps write to (paperExportDir).
import { copyFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { paperExportDir } from "./paper-latex.mjs";

const licence = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "LICENSE");
const target = join(process.argv[2] ?? paperExportDir(), "LICENSE");
copyFileSync(licence, target);
console.log(`[export-licence] ${licence} -> ${target}`);
