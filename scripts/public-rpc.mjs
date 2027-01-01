// The free public Sepolia endpoint, with no key: the default of the scripts that
// read Sepolia and the endpoint CI builds and tests against. Imported by those
// scripts. A workflow runs this file to read it:
//
//   node scripts/public-rpc.mjs

import { isProgram } from "./run-as-program.mjs";

export const PUBLIC_SEPOLIA_RPC_URL = "https://ethereum-sepolia-rpc.publicnode.com";

if (isProgram(import.meta.url)) console.log(PUBLIC_SEPOLIA_RPC_URL);
