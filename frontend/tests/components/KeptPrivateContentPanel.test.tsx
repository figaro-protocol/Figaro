/**
 * The holder's controls over the private content this browser keeps for it:
 * "Export encrypted" and "Import a file".
 *
 * Proves: the encrypted export saves a file in the encrypted format that the
 * same wallet's key opens to the plaintext export; with no wallet, or a wallet
 * whose two signatures differ, nothing is saved and the reason is shown; an
 * imported encrypted file is opened and its plaintext handed to the checked
 * import; a file another wallet exported is refused and nothing is imported.
 *
 * Mutations caught: the encrypted button saving the plaintext; saving with no
 * key; importing the ciphertext unopened; importing a file named for another
 * wallet.
 */
import React from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { privateKeyToAccount } from "viem/accounts";
import type { Hex } from "viem";

const PLAINTEXT = JSON.stringify({ format: "the plaintext export", entries: [1, 2] });

const m = vi.hoisted(() => ({
    walletClient: null as null | { signMessage: (a: { message: string }) => Promise<Hex> },
    saved: [] as Array<{ blob: Blob; name: string }>,
    imported: [] as string[],
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock({}, { useWalletClient: () => ({ data: m.walletClient }) }));
vi.mock("@/lib/shared/download", () => ({ saveBlob: (blob: Blob, name: string) => { m.saved.push({ blob, name }); } }));
vi.mock("@/components/runtime/StorageStandingLine", () => ({ StorageStandingLine: () => null }));
vi.mock("@/lib/core/witnessContent", () => ({
    countHeldWitnessContent: () => 2,
    heldSealingKeys: () => ({ keys: [] }),
    exportKeptWitnessContent: () => PLAINTEXT,
    forgetHeldWitnessContent: () => 0,
    importKeptWitnessContent: (_holder: unknown, text: string) => {
        m.imported.push(text);
        return { kept: 2, dropped: 0 };
    },
}));

import { KeptPrivateContentPanel } from "@/components/runtime/KeptPrivateContentPanel";
import { holdingsKeyFromWallet, isHoldingsFile, openHoldings, sealHoldings } from "@/lib/data/holdingsFile";

const account = privateKeyToAccount(`0x${"11".repeat(32)}`);
const other = privateKeyToAccount(`0x${"22".repeat(32)}`);
const HOLDER = { address: account.address, chainId: 31337 };
const signer = (a: typeof account) => ({ signMessage: ({ message }: { message: string }) => a.signMessage({ message }) });

/** The text of a file the test saved or will pick, read as the browser reads it. */
const textOf = (blob: Blob) => new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(blob);
});

/** The panel's note, once the act it reports has finished: signing twice,
 *  deriving the key and sealing or opening the file take several turns. */
const settle = () => screen.findByTestId("kept-private-content-note", undefined, { timeout: 10_000 });

/** Pick `text` as the file to import. */
async function pick(text: string) {
    const file = new File([text], "holdings.json", { type: "application/json" });
    Object.defineProperty(file, "text", { value: () => Promise.resolve(text) });
    fireEvent.change(screen.getByTestId("kept-private-content-file"), { target: { files: [file] } });
    await settle();
}

describe("KeptPrivateContentPanel: the encrypted export and the import", () => {
    beforeEach(() => {
        m.walletClient = null;
        m.saved = [];
        m.imported = [];
    });

    it("saves an encrypted file that the same wallet's key opens to the plaintext export", async () => {
        m.walletClient = signer(account);
        render(<KeptPrivateContentPanel holder={HOLDER} />);
        fireEvent.click(screen.getByTestId("kept-private-content-export-encrypted"));
        await settle();
        expect(m.saved).toHaveLength(1);
        const saved = await textOf(m.saved[0].blob);
        expect(isHoldingsFile(saved)).toBe(true);
        expect(saved).not.toContain("the plaintext export");
        const derived = await holdingsKeyFromWallet((message) => account.signMessage({ message }), HOLDER, window.location.origin);
        if ("refusal" in derived) throw new Error(derived.refusal);
        expect(await openHoldings(saved, derived.key, HOLDER)).toEqual({ plaintext: PLAINTEXT });
        expect(screen.getByTestId("kept-private-content-note").textContent).toContain("encrypted with a key only this wallet's signature gives");
    });

    it("saves nothing with no wallet connected, and says why", async () => {
        render(<KeptPrivateContentPanel holder={HOLDER} />);
        fireEvent.click(screen.getByTestId("kept-private-content-export-encrypted"));
        await settle();
        expect(m.saved).toHaveLength(0);
        expect(screen.getByTestId("kept-private-content-note").textContent).toContain("Connect the wallet");
    });

    it("saves nothing for a wallet whose two signatures differ", async () => {
        let n = 0;
        m.walletClient = { signMessage: async () => (`0x${(++n).toString(16).padStart(130, "0")}` as Hex) };
        render(<KeptPrivateContentPanel holder={HOLDER} />);
        fireEvent.click(screen.getByTestId("kept-private-content-export-encrypted"));
        await settle();
        expect(m.saved).toHaveLength(0);
        expect(screen.getByTestId("kept-private-content-note").textContent).toContain("two different signatures");
    });

    it("opens an imported encrypted file and hands its plaintext to the checked import", async () => {
        m.walletClient = signer(account);
        const derived = await holdingsKeyFromWallet((message) => account.signMessage({ message }), HOLDER, window.location.origin);
        if ("refusal" in derived) throw new Error(derived.refusal);
        render(<KeptPrivateContentPanel holder={HOLDER} />);
        await pick(await sealHoldings(PLAINTEXT, derived.key, HOLDER));
        expect(m.imported).toEqual([PLAINTEXT]);
        expect(screen.getByTestId("kept-private-content-note").textContent).toBe("Imported 2 entries.");
    });

    it("refuses a file another wallet exported, and imports nothing", async () => {
        m.walletClient = signer(account);
        const otherHolder = { address: other.address, chainId: 31337 };
        const derived = await holdingsKeyFromWallet((message) => other.signMessage({ message }), otherHolder, window.location.origin);
        if ("refusal" in derived) throw new Error(derived.refusal);
        render(<KeptPrivateContentPanel holder={HOLDER} />);
        await pick(await sealHoldings(PLAINTEXT, derived.key, otherHolder));
        expect(m.imported).toEqual([]);
        expect(screen.getByTestId("kept-private-content-note").textContent).toContain("another wallet");
    });

    it("hands a plaintext file to the checked import as it is", async () => {
        render(<KeptPrivateContentPanel holder={HOLDER} />);
        await pick(PLAINTEXT);
        expect(m.imported).toEqual([PLAINTEXT]);
    });
});
