/**
 * The signer's keystore custody, `decryptKeystore` of `src/signer/keystore.ts`:
 * what it decrypts and each file it refuses, by the refusal's own words.
 */
import { createCipheriv, pbkdf2Sync, scryptSync } from "node:crypto";
import { describe, expect, it } from "vitest";
import { keccak256, type Hex } from "viem";
import { decryptKeystore, type KeystoreV3 } from "../src/signer/keystore.js";

const KEY = `0x${"0123456789abcdef".repeat(4)}` as Hex;
const PASS = "open sesame";
const SALT = Buffer.from("5a".repeat(32), "hex");
const IV = Buffer.from("1b".repeat(16), "hex");

type Crypto = NonNullable<KeystoreV3["crypto"]>;

/** Seal `plain` under `dk` as a Web3 Secret Storage file does. */
function seal(dk: Buffer, plain: Buffer, kdf: string, kdfparams: Record<string, unknown>): Crypto {
    const cipher = createCipheriv("aes-128-ctr", dk.subarray(0, 16), IV);
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
    return {
        cipher: "aes-128-ctr",
        ciphertext: ciphertext.toString("hex"),
        cipherparams: { iv: IV.toString("hex") },
        kdf,
        kdfparams,
        mac: keccak256(Buffer.concat([dk.subarray(16, 32), ciphertext])),
    };
}

const keyBytes = Buffer.from(KEY.slice(2), "hex");

function pbkdf2Crypto(plain: Buffer = keyBytes, dklen = 32): Crypto {
    const dk = pbkdf2Sync(PASS, SALT, 1000, dklen, "sha256");
    return seal(dk, plain, "pbkdf2", { c: 1000, dklen, prf: "hmac-sha256", salt: SALT.toString("hex") });
}

function scryptCrypto(n: number, r: number, dklen = 32): Crypto {
    const dk = scryptSync(PASS, SALT, dklen, { N: n, r, p: 1, maxmem: 256 * n * r });
    return seal(dk, keyBytes, "scrypt", { n, r, p: 1, dklen, salt: SALT.toString("hex") });
}

const v3 = (crypto: Crypto): KeystoreV3 => ({ version: 3, crypto });
const withParams = (c: Crypto, patch: Record<string, unknown>): Crypto => ({ ...c, kdfparams: { ...c.kdfparams, ...patch } });

describe("keystore — what it decrypts", () => {
    it("decrypts a pbkdf2 keystore", () => {
        expect(decryptKeystore(v3(pbkdf2Crypto()), PASS)).toBe(KEY);
    });

    it("decrypts a keystore whose derived key is longer than 32 bytes", () => {
        expect(decryptKeystore(v3(pbkdf2Crypto(keyBytes, 64)), PASS)).toBe(KEY);
        expect(decryptKeystore(v3(scryptCrypto(1024, 8, 64)), PASS)).toBe(KEY);
    });

    it("sizes scrypt's memory to the parameters, an odd block size included", () => {
        expect(decryptKeystore(v3(scryptCrypto(1024, 3)), PASS)).toBe(KEY);
    });

    it("reads the section under its capitalized name", () => {
        expect(decryptKeystore({ version: 3, Crypto: pbkdf2Crypto() }, PASS)).toBe(KEY);
    });
});

describe("keystore — what it refuses", () => {
    it("refuses a version other than 3, lower or higher", () => {
        expect(() => decryptKeystore({ version: 2, crypto: pbkdf2Crypto() }, PASS)).toThrow("keystore: unsupported version 2");
        expect(() => decryptKeystore({ version: 4, crypto: pbkdf2Crypto() }, PASS)).toThrow("keystore: unsupported version 4");
    });

    it("refuses a version or a name that only resembles the one it reads", () => {
        const c = pbkdf2Crypto();
        const loose = (value: unknown) => value as never;
        expect(() => decryptKeystore({ version: loose("3"), crypto: c }, PASS)).toThrow("keystore: unsupported version 3");
        expect(() => decryptKeystore(v3({ ...c, cipher: loose(["aes-128-ctr"]) }), PASS)).toThrow("keystore: unsupported cipher");
        expect(() => decryptKeystore(v3({ ...c, kdf: loose(["pbkdf2"]) }), PASS)).toThrow("keystore: unsupported kdf");
        expect(() => decryptKeystore(v3({ ...scryptCrypto(1024, 8), kdf: loose(["scrypt"]) }), PASS)).toThrow("keystore: unsupported kdf");
        expect(() => decryptKeystore(v3(withParams(c, { prf: ["hmac-sha256"] })), PASS)).toThrow("keystore: unsupported prf");
    });

    it("refuses a file with no crypto section, and one whose lowercase section is present and empty", () => {
        expect(() => decryptKeystore({ version: 3 }, PASS)).toThrow("keystore: missing crypto section");
        const emptyLower = { version: 3, crypto: "", Crypto: pbkdf2Crypto() } as unknown as KeystoreV3;
        expect(() => decryptKeystore(emptyLower, PASS)).toThrow("keystore: missing crypto section");
    });

    it("refuses another cipher, wherever its name sorts", () => {
        for (const cipher of ["aes-128-cbc", "aes-256-ctr"]) {
            expect(() => decryptKeystore(v3({ ...pbkdf2Crypto(), cipher }), PASS)).toThrow(`keystore: unsupported cipher ${cipher}`);
        }
    });

    it("refuses a derived-key length that is no integer of at least 32", () => {
        for (const dklen of [16, 31, 32.5, "x", undefined]) {
            for (const c of [pbkdf2Crypto(), scryptCrypto(1024, 8)]) {
                expect(() => decryptKeystore(v3(withParams(c, { dklen })), PASS)).toThrow("keystore: dklen must be an integer >= 32");
            }
        }
    });

    it("refuses a key derivation it does not know, wherever its name sorts", () => {
        for (const kdf of ["aaa", "zzz", "argon2"]) {
            expect(() => decryptKeystore(v3({ ...pbkdf2Crypto(), kdf }), PASS)).toThrow(`keystore: unsupported kdf ${kdf}`);
        }
    });

    it("refuses a pbkdf2 function other than hmac-sha256, wherever its name sorts", () => {
        for (const prf of ["aaa", "hmac-sha512", "zzz", undefined]) {
            expect(() => decryptKeystore(v3(withParams(pbkdf2Crypto(), { prf })), PASS)).toThrow(`keystore: unsupported prf ${String(prf)}`);
        }
    });

    it("refuses a MAC of another length as a mismatch, shorter or longer", () => {
        const c = pbkdf2Crypto();
        for (const mac of [c.mac.slice(0, -2), `${c.mac}00`]) {
            expect(() => decryptKeystore(v3({ ...c, mac }), PASS)).toThrow("keystore: MAC mismatch");
        }
    });

    it("refuses a decrypted key that is not 32 bytes, shorter or longer", () => {
        for (const plain of [keyBytes.subarray(0, 31), Buffer.concat([keyBytes, Buffer.from([7])])]) {
            expect(() => decryptKeystore(v3(pbkdf2Crypto(plain)), PASS)).toThrow("keystore: decrypted key is not 32 bytes");
        }
    });
});
