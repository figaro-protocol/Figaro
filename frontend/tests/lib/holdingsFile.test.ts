/**
 * The encrypted export of a holder's private entries: a key derived from the
 * wallet's signature, the plaintext export sealed under it, and opened again
 * only by the same wallet on the same chain.
 *
 * Mutations caught: a key that does not depend on the signature (another
 * wallet's key opens the file); accepting a wallet whose two signatures
 * differ; opening a file named for another wallet or chain; a message that
 * names no origin.
 */
import { describe, expect, it } from "vitest";
import { privateKeyToAccount } from "viem/accounts";
import { keccak256, toHex, type Hex } from "viem";
import {
    HOLDINGS_FILE_FORMAT,
    holdingsKeyFromWallet,
    holdingsKeyMessage,
    isHoldingsFile,
    openHoldings,
    sealHoldings,
} from "@/lib/data/holdingsFile";

const ORIGIN = "http://localhost:3000";
const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
const other = privateKeyToAccount(`0x${"22".repeat(32)}`);
const holder = { address: account.address, chainId: 31337 };
const otherHolder = { address: other.address, chainId: 31337 };
const sign = (a: typeof account) => (message: string) => a.signMessage({ message });

const PLAINTEXT = JSON.stringify({ format: "an export", chainId: 31337, address: account.address.toLowerCase(), entries: [] });

async function keyOf(a: typeof account, h: typeof holder): Promise<Hex> {
    const derived = await holdingsKeyFromWallet(sign(a), h, ORIGIN);
    if ("refusal" in derived) throw new Error(derived.refusal);
    return derived.key;
}

describe("holdingsFile", () => {
    it("names its purpose, the origin, the chain and the wallet in the message signed", () => {
        const message = holdingsKeyMessage(holder, ORIGIN);
        expect(message).toContain(ORIGIN);
        expect(message).toContain("31337");
        expect(message).toContain(account.address.toLowerCase());
        expect(message).toContain("export of your private entries");
    });

    it("round-trips: the same wallet opens what it sealed, and the file holds no plaintext", async () => {
        const file = await sealHoldings(PLAINTEXT, await keyOf(account, holder), holder);
        expect(isHoldingsFile(file)).toBe(true);
        expect(JSON.parse(file).format).toBe(HOLDINGS_FILE_FORMAT);
        expect(file).not.toContain("an export");
        const opened = await openHoldings(file, await keyOf(account, holder), holder);
        expect(opened).toEqual({ plaintext: PLAINTEXT });
    });

    it("refuses a wallet whose two signatures over the message differ", async () => {
        let n = 0;
        const unsteady = async () => keccak256(toHex(`signature ${n++}`)) as Hex;
        const derived = await holdingsKeyFromWallet(unsteady, holder, ORIGIN);
        expect(derived).toEqual({ refusal: expect.stringContaining("two different signatures") });
    });

    it("refuses a file made for another wallet, and another wallet's key does not open it", async () => {
        const file = await sealHoldings(PLAINTEXT, await keyOf(account, holder), holder);
        const named = await openHoldings(file, await keyOf(other, otherHolder), otherHolder);
        expect(named).toEqual({ refusal: expect.stringContaining("another wallet") });
        // The same file, its header rewritten to the other wallet: the key still does not open it.
        const rewritten = JSON.stringify({ ...JSON.parse(file), address: other.address.toLowerCase() });
        const forced = await openHoldings(rewritten, await keyOf(other, otherHolder), otherHolder);
        expect(forced).toEqual({ refusal: expect.stringContaining("does not open") });
    });

    it("refuses a file made on another chain", async () => {
        const file = await sealHoldings(PLAINTEXT, await keyOf(account, holder), holder);
        const elsewhere = { ...holder, chainId: 1 };
        expect(await openHoldings(file, await keyOf(account, elsewhere), elsewhere)).toEqual({ refusal: expect.stringContaining("another chain") });
    });

    it("reads a plaintext export as no encrypted file", () => {
        expect(isHoldingsFile(PLAINTEXT)).toBe(false);
        expect(isHoldingsFile("not json")).toBe(false);
    });
});
