/**
 * The creation code of Safe 1.4.1's proxy, as its proxy factory answers it:
 * what the tests of safe-treasury.mjs derive a Safe's address from.
 */
import fs from "node:fs";

export const proxyCreationCode = fs.readFileSync(new URL("./safe-proxy-creation-code-1.4.1.hex", import.meta.url), "utf8").trim();
