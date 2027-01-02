// The free public Sepolia endpoint, with no key: the default of the scripts and
// the browser specs that read Sepolia, and the endpoint CI builds and tests
// against. No `import.meta` here, so a Playwright helper can load it as well as
// Node. A workflow reads it with:
//
//   node -e 'import("./scripts/public-rpc.mjs").then((m) => console.log(m.PUBLIC_SEPOLIA_RPC_URL))'

export const PUBLIC_SEPOLIA_RPC_URL = "https://ethereum-sepolia-rpc.publicnode.com";
