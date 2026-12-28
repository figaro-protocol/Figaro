/**
 * The token report against real token contracts on a chain.
 *
 * The file starts its own Anvil on port 18575, deploys the repository's mock
 * tokens from out/ (`forge build`), and reads each through
 * `readTokenReport`:
 *
 * - `MockERC20`, a plain token: no property;
 * - `MockERC20FeeOnTransfer`, which keeps 1 wei of each `transferFrom`: a fee
 *   on the `transferFrom` leg, as a fact, and none on `transfer`;
 * - `MockERC20Blocklist`, which blocks a wallet: its `blocked(address)` and
 *   `setBlocked(address,bool)` as guesses, with the view's answer for the
 *   holder, and the fee not determined once the holder is blocked;
 * - `MockERC20Rebasing`: no property, since a rebase is not seen in one read;
 * - a plain token whose EIP-1967 implementation slot Anvil sets to the
 *   blocklist token: the slot as a fact, and the blocklist's selectors found
 *   in the implementation's code;
 * - `MockReentrantToken`, armed to call the account the report sends to:
 *   the probe code ran at the recipient on both legs, as facts;
 * - `MockERC20AsksItsSender`, which moves tokens out of an
 *   account with code only on that code's answer: the `transferFrom` leg
 *   reverts with the probe code at the holder and goes through with none, as
 *   a fact.
 *
 * It fails at collection when the `anvil` binary or an artifact is missing,
 * and never skips. It is one of the SDK's chain files
 * (vitest.chain.config.ts).
 */
import type { ChildProcess } from "node:child_process";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
    createPublicClient, createTestClient, createWalletClient, getAddress, http, keccak256, parseAbi, stringToHex,
    type Address,
} from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { foundry } from "viem/chains";
import { UPGRADE_STORAGE_KEYS, readTokenReport, type TokenFinding } from "../src/index.js";
import { MOCK_ERC20_ABI, deployContract, loadBytecode, requireAnvilBinary, sendCall, startAnvil, type Wallet } from "./batchHarness.js";
import { ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.js";

requireAnvilBinary();
// Read every artifact at collection, so a missing one fails the file.
const BYTECODE = {
    plain: loadBytecode("MockERC20.sol/MockERC20.json"),
    fee: loadBytecode("MockERC20FeeOnTransfer.sol/MockERC20FeeOnTransfer.json"),
    blocklist: loadBytecode("MockERC20Blocklist.sol/MockERC20Blocklist.json"),
    rebasing: loadBytecode("MockERC20Rebasing.sol/MockERC20Rebasing.json"),
    reentrant: loadBytecode("MockReentrantToken.sol/MockReentrantToken.json"),
    asksSender: loadBytecode("MockERC20AsksItsSender.sol/MockERC20AsksItsSender.json"),
};
/** The tokens whose constructor takes no name and symbol. */
const NO_ARGS: ReadonlySet<keyof typeof BYTECODE> = new Set(["rebasing", "reentrant", "asksSender"]);

const ANVIL_PORT = 18575;
const RPC_URL = `http://127.0.0.1:${ANVIL_PORT}`;
// anvil[0] deploys; anvil[1] holds the tokens the report simulates a transfer of.
const deployer = privateKeyToAccount(ANVIL_KEYS[0]);
const holder = privateKeyToAccount(ANVIL_KEYS[1]);
const AMOUNT = 1_000n;

const BLOCKLIST_ABI = parseAbi(["function setBlocked(address wallet, bool isBlocked) external"]);

describe("the token report, read from mock tokens on a chain", () => {
    const transport = http(RPC_URL);
    const publicClient = createPublicClient({ chain: foundry, transport, cacheTime: 0 });
    const testClient = createTestClient({ chain: foundry, transport, mode: "anvil" });
    const wallet: Wallet = createWalletClient({ chain: foundry, transport, account: deployer });
    let anvil: ChildProcess | undefined;
    const tokens = {} as Record<keyof typeof BYTECODE, Address>;

    async function deploy(name: keyof typeof BYTECODE): Promise<Address> {
        const args = NO_ARGS.has(name) ? [] : ["Token", "TKN"];
        const abi = NO_ARGS.has(name) ? parseAbi(["constructor()"]) : MOCK_ERC20_ABI;
        return getAddress(await deployContract(publicClient, wallet, abi, BYTECODE[name], args));
    }

    const send = (address: Address, abi: readonly unknown[], functionName: string, args: readonly unknown[]) =>
        sendCall(publicClient, wallet, address, abi, functionName, args);

    const probe = { holder: holder.address, amount: AMOUNT };
    const properties = (findings: TokenFinding[]) => findings.map((f) => `${f.property}:${f.certainty}`).sort();

    beforeAll(async () => {
        anvil = await startAnvil(ANVIL_PORT);
        for (const name of Object.keys(BYTECODE) as (keyof typeof BYTECODE)[]) {
            tokens[name] = await deploy(name);
            await send(tokens[name], MOCK_ERC20_ABI, "mint", [holder.address, 10n * AMOUNT]);
        }
    });

    afterAll(() => {
        if (anvil && anvil.exitCode === null) anvil.kill("SIGTERM");
    });

    it("names no property for a plain token", async () => {
        const report = await readTokenReport(publicClient, tokens.plain, probe);
        expect(report.block).not.toBeNull();
        expect(report.findings).toEqual([]);
        expect(report.truthBoundary).toBe("composition-derived");
    });

    it("names the fee on the transferFrom leg as a fact, and none on transfer", async () => {
        const report = await readTokenReport(publicClient, tokens.fee, probe);
        expect(report.findings).toEqual([
            expect.objectContaining({ property: "fee-on-transfer", certainty: "fact", leg: "transferFrom", amount: AMOUNT, received: AMOUNT - 1n }),
        ]);
    });

    it("guesses the blocklist from its functions, with the view's answer for the holder", async () => {
        const report = await readTokenReport(publicClient, tokens.blocklist, probe);
        expect(properties(report.findings)).toEqual(["blocklist:guess", "blocklist:guess"]);
        expect(report.findings).toEqual(expect.arrayContaining([
            expect.objectContaining({ signature: "blocked(address)", foundIn: tokens.blocklist, answer: false, answeredFor: holder.address }),
            expect.objectContaining({ signature: "setBlocked(address,bool)", foundIn: tokens.blocklist }),
        ]));
    });

    it("leaves the fee not determined when the blocked holder's simulated transfer reverts", async () => {
        await send(tokens.blocklist, BLOCKLIST_ABI, "setBlocked", [holder.address, true]);
        const report = await readTokenReport(publicClient, tokens.blocklist, probe);
        expect(report.findings).toEqual(expect.arrayContaining([
            expect.objectContaining({ signature: "blocked(address)", answer: true }),
            expect.objectContaining({ property: "fee-on-transfer", certainty: "not-determined", reason: expect.stringMatching(/transferFrom leg .*reverted in eth_simulateV1/) }),
            expect.objectContaining({ property: "fee-on-transfer", certainty: "not-determined", reason: expect.stringMatching(/transfer leg .*reverted in eth_simulateV1/) }),
        ]));
        expect(report.findings.some((f) => f.property === "fee-on-transfer" && f.certainty === "fact")).toBe(false);
    });

    it("names no property for a rebasing token, which one read does not show", async () => {
        const report = await readTokenReport(publicClient, tokens.rebasing, probe);
        expect(report.findings).toEqual([]);
    });

    it("names the recipient's code run by a token that calls the account it is sent to, on both legs", async () => {
        // The address the report's simulated transfers name as recipient.
        const recipient = getAddress(`0x${keccak256(stringToHex("figaro:token-report:recipient")).slice(26)}`);
        await send(tokens.reentrant, parseAbi(["function arm(address target, bytes data) external"]), "arm", [recipient, "0x"]);
        const report = await readTokenReport(publicClient, tokens.reentrant, probe);
        expect(report.findings).toEqual([
            expect.objectContaining({ property: "holder-call", certainty: "fact", how: "code-ran", leg: "transferFrom", party: "recipient" }),
            expect.objectContaining({ property: "holder-call", certainty: "fact", how: "code-ran", leg: "transfer", party: "recipient" }),
        ]);
    });

    it("names a pull that reverts with code at the holder and goes through with none, as a fact", async () => {
        const report = await readTokenReport(publicClient, tokens.asksSender, probe);
        expect(report.findings).toEqual([
            expect.objectContaining({ property: "holder-call", certainty: "fact", how: "depends-on-code", leg: "transferFrom" }),
        ]);
    });

    it("names a non-zero EIP-1967 implementation slot as a fact, and searches the implementation's code", async () => {
        // A plain token with its implementation slot set to the blocklist
        // token's address: the slot is read as a fact, and the blocklist's
        // selectors are found in the code it names.
        const word = `0x${tokens.blocklist.slice(2).toLowerCase().padStart(64, "0")}` as const;
        await testClient.setStorageAt({ address: tokens.plain, index: UPGRADE_STORAGE_KEYS["eip1967-implementation"], value: word });
        const report = await readTokenReport(publicClient, tokens.plain, probe);
        expect(report.findings).toEqual(expect.arrayContaining([
            expect.objectContaining({ property: "upgrade", certainty: "fact", standard: "eip1967-implementation", value: word }),
            expect.objectContaining({ property: "blocklist", certainty: "guess", signature: "setBlocked(address,bool)", foundIn: tokens.blocklist }),
        ]));
        expect(properties(report.findings).filter((p) => p.startsWith("upgrade"))).toEqual(["upgrade:fact"]);
    });
});
