// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";
import config from "../../next.config.mjs";

const BUILD = "phase-production-build";

/** A deploy build's env: the XMTP network named, no test opt-in. */
function deployEnv(extra: Record<string, string>) {
    vi.stubEnv("FIGARO_ALLOW_TEST_HELPERS", "");
    vi.stubEnv("NEXT_PUBLIC_XMTP_ENV", "production");
    vi.stubEnv("NEXT_PUBLIC_CHAIN", "");
    vi.stubEnv("NEXT_PUBLIC_IPFS_API_URL", "");
    for (const name of ["NEXT_PUBLIC_RPC_URL", "NEXT_PUBLIC_RPC_URL_BY_CHAIN", "RPC_URL", "SEPOLIA_RPC_URL", "MAINNET_RPC_URL", "FIGARO_ANALYST_CROSSCHECK_RPC_URLS"]) {
        vi.stubEnv(name, "");
    }
    for (const [k, v] of Object.entries(extra)) vi.stubEnv(k, v);
}

describe("next.config: a build for a public chain names no IPFS node", () => {
    afterEach(() => vi.unstubAllEnvs());

    it("refuses a Sepolia build that names a node", () => {
        deployEnv({ NEXT_PUBLIC_CHAIN: "sepolia", NEXT_PUBLIC_IPFS_API_URL: "http://127.0.0.1:5001" });
        expect(() => config(BUILD)).toThrow(/NEXT_PUBLIC_IPFS_API_URL/);
    });

    it("refuses a mainnet build that names a remote node", () => {
        deployEnv({ NEXT_PUBLIC_CHAIN: "mainnet", NEXT_PUBLIC_IPFS_API_URL: "https://node.example" });
        expect(() => config(BUILD)).toThrow(/public chain "mainnet"/);
    });

    it("passes a public build that names none", () => {
        deployEnv({ NEXT_PUBLIC_CHAIN: "sepolia" });
        expect(() => config(BUILD)).not.toThrow();
    });

    it("passes the devnet build (chain unset) with its local Kubo", () => {
        deployEnv({ NEXT_PUBLIC_XMTP_ENV: "dev", NEXT_PUBLIC_IPFS_API_URL: "http://127.0.0.1:5001" });
        expect(() => config(BUILD)).not.toThrow();
    });

    it("passes a registry chain whose RPC is the loopback (anvil)", () => {
        deployEnv({ NEXT_PUBLIC_XMTP_ENV: "dev", NEXT_PUBLIC_CHAIN: "anvil", NEXT_PUBLIC_IPFS_API_URL: "http://127.0.0.1:5001" });
        expect(() => config(BUILD)).not.toThrow();
    });

    it("passes the e2e harness's Sepolia build, which opts in with FIGARO_ALLOW_TEST_HELPERS=1", () => {
        deployEnv({ FIGARO_ALLOW_TEST_HELPERS: "1", NEXT_PUBLIC_CHAIN: "sepolia", NEXT_PUBLIC_IPFS_API_URL: "http://127.0.0.1:5001" });
        expect(() => config(BUILD)).not.toThrow();
    });

    it("refuses a deploy build that names the local XMTP broker", () => {
        deployEnv({ NEXT_PUBLIC_XMTP_ENV: "local", NEXT_PUBLIC_XMTP_API_URL: "http://localhost:5050" });
        expect(() => config(BUILD)).toThrow(/NEXT_PUBLIC_XMTP_ENV is "local"/);
    });

    it("refuses a deploy build that moves the e2e sessions onto XMTP", () => {
        deployEnv({ NEXT_PUBLIC_E2E_HANDOFF_CHANNEL: "xmtp" });
        expect(() => config(BUILD)).toThrow(/NEXT_PUBLIC_E2E_HANDOFF_CHANNEL/);
    });

    it.each([
        ["NEXT_PUBLIC_ENABLE_TEST_HELPERS", "1"],
        ["NEXT_PUBLIC_USE_TEST_SIGNER", "true"],
        ["NEXT_PUBLIC_TEST_PRIVATE_KEY", `0x${"11".repeat(32)}`],
        ["NEXT_PUBLIC_DEV_ADDRESS", "0x70997970c51812dc3a010c7d01b50e0d17dc79c8"],
    ])("refuses a deploy build that sets %s, and passes it once the harness opts in", (flag, value) => {
        deployEnv({ [flag]: value });
        expect(() => config(BUILD)).toThrow(new RegExp(`test-helper flag\\(s\\) set in a production build: ${flag}`));
        deployEnv({ [flag]: value, FIGARO_ALLOW_TEST_HELPERS: "1" });
        expect(() => config(BUILD)).not.toThrow();
    });

    it("reads a test flag set to 0 or false as unset", () => {
        deployEnv({ NEXT_PUBLIC_ENABLE_TEST_HELPERS: "0", NEXT_PUBLIC_USE_TEST_SIGNER: "false" });
        expect(() => config(BUILD)).not.toThrow();
    });

    it("passes the e2e harness's build over the local broker, which opts in with FIGARO_ALLOW_TEST_HELPERS=1", () => {
        deployEnv({
            FIGARO_ALLOW_TEST_HELPERS: "1",
            NEXT_PUBLIC_XMTP_ENV: "local",
            NEXT_PUBLIC_XMTP_API_URL: "http://localhost:5050",
            NEXT_PUBLIC_E2E_HANDOFF_CHANNEL: "xmtp",
            NEXT_PUBLIC_IPFS_API_URL: "http://127.0.0.1:5001",
        });
        expect(() => config(BUILD)).not.toThrow();
    });

    it("checks nothing outside the production-build phase", () => {
        deployEnv({ NEXT_PUBLIC_CHAIN: "sepolia", NEXT_PUBLIC_IPFS_API_URL: "http://127.0.0.1:5001" });
        expect(() => config("phase-production-server")).not.toThrow();
    });
});

describe("next.config: the site's endpoint for each chain names no private endpoint", () => {
    afterEach(() => vi.unstubAllEnvs());

    const KEYED = "https://sepolia.provider.example/v3/0123456789abcdef";
    const PUBLIC = "https://public-rpc.example";
    const map = (entries: Record<string, string>) => JSON.stringify(entries);

    it("passes a map of free public endpoints, one for each chain", () => {
        deployEnv({ NEXT_PUBLIC_CHAIN: "sepolia", SEPOLIA_RPC_URL: KEYED, NEXT_PUBLIC_RPC_URL_BY_CHAIN: map({ "11155111": PUBLIC, "1": "https://mainnet-public.example" }) });
        expect(() => config(BUILD)).not.toThrow();
    });

    it("passes a chain named by a list of free public endpoints, tried in order", () => {
        deployEnv({ NEXT_PUBLIC_CHAIN: "sepolia", SEPOLIA_RPC_URL: KEYED, NEXT_PUBLIC_RPC_URL_BY_CHAIN: JSON.stringify({ "11155111": [PUBLIC, "https://second-public.example"] }) });
        expect(() => config(BUILD)).not.toThrow();
    });

    it("refuses a list that holds a private endpoint, and never prints it", () => {
        deployEnv({ NEXT_PUBLIC_CHAIN: "sepolia", SEPOLIA_RPC_URL: KEYED, NEXT_PUBLIC_RPC_URL_BY_CHAIN: JSON.stringify({ "11155111": [PUBLIC, KEYED] }) });
        expect(() => config(BUILD)).toThrow(/for chain 11155111, the endpoint SEPOLIA_RPC_URL holds/);
        expect(() => config(BUILD)).not.toThrow(/0123456789abcdef/);
    });

    it("refuses an empty list, and a list with an element that is not an http(s) address", () => {
        deployEnv({ NEXT_PUBLIC_RPC_URL_BY_CHAIN: JSON.stringify({ "11155111": [] }) });
        expect(() => config(BUILD)).toThrow(/the entry "11155111"/);
        deployEnv({ NEXT_PUBLIC_RPC_URL_BY_CHAIN: JSON.stringify({ "11155111": [PUBLIC, "ws://public-rpc.example"] }) });
        expect(() => config(BUILD)).toThrow(/the entry "11155111"/);
    });

    it("passes a build that names no endpoint for any chain", () => {
        deployEnv({ NEXT_PUBLIC_CHAIN: "sepolia" });
        expect(() => config(BUILD)).not.toThrow();
    });

    for (const variable of ["RPC_URL", "SEPOLIA_RPC_URL", "MAINNET_RPC_URL"]) {
        it(`refuses an entry equal to ${variable}, and never prints the endpoint`, () => {
            deployEnv({ NEXT_PUBLIC_CHAIN: "sepolia", [variable]: KEYED, NEXT_PUBLIC_RPC_URL_BY_CHAIN: map({ "11155111": `${KEYED}/` }) });
            expect(() => config(BUILD)).toThrow(new RegExp(`for chain 11155111, the endpoint ${variable} holds`));
            expect(() => config(BUILD)).not.toThrow(/0123456789abcdef/);
        });
    }

    it("refuses an entry equal to any one of the analyst's cross-check endpoints", () => {
        deployEnv({
            NEXT_PUBLIC_CHAIN: "sepolia",
            FIGARO_ANALYST_CROSSCHECK_RPC_URLS: `https://other.example, ${KEYED}`,
            NEXT_PUBLIC_RPC_URL_BY_CHAIN: map({ "11155111": KEYED }),
        });
        expect(() => config(BUILD)).toThrow(/FIGARO_ANALYST_CROSSCHECK_RPC_URLS/);
    });

    it("refuses the e2e harness's build too: a key compiled in is published wherever the export goes", () => {
        deployEnv({ FIGARO_ALLOW_TEST_HELPERS: "1", NEXT_PUBLIC_CHAIN: "sepolia", SEPOLIA_RPC_URL: KEYED, NEXT_PUBLIC_RPC_URL_BY_CHAIN: map({ "11155111": KEYED }) });
        expect(() => config(BUILD)).toThrow(/SEPOLIA_RPC_URL/);
    });

    it("refuses a map it cannot read", () => {
        deployEnv({ NEXT_PUBLIC_RPC_URL_BY_CHAIN: PUBLIC });
        expect(() => config(BUILD)).toThrow(/is not a JSON object/);
        deployEnv({ NEXT_PUBLIC_RPC_URL_BY_CHAIN: map({ sepolia: PUBLIC }) });
        expect(() => config(BUILD)).toThrow(/the entry "sepolia"/);
        deployEnv({ NEXT_PUBLIC_RPC_URL_BY_CHAIN: map({ "11155111": "ws://public-rpc.example" }) });
        expect(() => config(BUILD)).toThrow(/the entry "11155111"/);
    });

    it("refuses the single-chain setting it replaced, which no page reads", () => {
        deployEnv({ NEXT_PUBLIC_CHAIN: "sepolia", NEXT_PUBLIC_RPC_URL: PUBLIC });
        expect(() => config(BUILD)).toThrow(/NEXT_PUBLIC_RPC_URL is set, and no page reads it/);
    });
});
