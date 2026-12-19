import { afterEach, describe, expect, it } from "vitest";
import { registrarAccount } from "@/scripts/populate-clauses.mjs";
import { ANVIL_ACCOUNTS, ANVIL_KEYS } from "../anvilAccounts";

// anvil[0] of the default mnemonic: a key every Foundry install prints, so a
// signer that falls back to it on a public chain signs for anyone.
const ANVIL_0 = ANVIL_ACCOUNTS[0];
const KEY = ANVIL_KEYS[1];

describe("registrarAccount", () => {
    const saved = process.env.REGISTRAR_PRIVATE_KEY;
    afterEach(() => {
        if (saved === undefined) delete process.env.REGISTRAR_PRIVATE_KEY;
        else process.env.REGISTRAR_PRIVATE_KEY = saved;
    });

    it("signs as anvil[0] on the devnet when no key is set", () => {
        delete process.env.REGISTRAR_PRIVATE_KEY;
        expect(registrarAccount(31337).address).toBe(ANVIL_0);
    });

    it("refuses to sign on any other chain when no key is set", () => {
        delete process.env.REGISTRAR_PRIVATE_KEY;
        expect(() => registrarAccount(11155111)).toThrow(/REGISTRAR_PRIVATE_KEY/);
        expect(() => registrarAccount(1)).toThrow(/REGISTRAR_PRIVATE_KEY/);
    });

    it("signs with the key it is given, on any chain", () => {
        process.env.REGISTRAR_PRIVATE_KEY = KEY;
        expect(registrarAccount(11155111).address).not.toBe(ANVIL_0);
    });
});
