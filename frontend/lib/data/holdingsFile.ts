/**
 * holdingsFile — the holder's export of its private entries, encrypted, so it
 * can carry them to another browser or device through any storage it chooses.
 *
 * The plaintext is the export `exportKeptWitnessContent` makes
 * (`lib/core/witnessContent.ts`), and an import of the opened text checks every
 * entry again. The key is derived by HKDF-SHA256 from the wallet's signature
 * over a message used for nothing else, which names its purpose, the site's
 * origin, the chain and the wallet; the text is encrypted with AES-256-GCM
 * (`wrapWithSharedSecret`). The wallet is asked to sign twice, and a wallet
 * whose two signatures differ is refused, since it could not open the file
 * again: that holder keeps the plaintext export instead.
 *
 * Nothing leaves the browser: no project service holds the file, the key or
 * the signature. A page that obtains the same signature obtains the key; the
 * message names its purpose and the origin so the holder can tell what it
 * signs.
 */
import { hexToBytes, toHex, type Hex } from "viem";
import { unwrapWithSharedSecret, wrapWithSharedSecret } from "@figaro-protocol/sdk/handoff";
import type { WitnessHolder } from "@/lib/shared/holderStorage";
import { hexEqual } from "@/lib/shared/evm";

/** The format an encrypted holdings file names. */
export const HOLDINGS_FILE_FORMAT = "figaro-holdings/2";

/** The message the wallet signs to derive the file's key. */
export function holdingsKeyMessage(holder: WitnessHolder, origin: string): string {
    return [
        "Figaro: derive the key that encrypts and opens the export of your private entries.",
        `Site: ${origin}`,
        `Chain: ${holder.chainId}`,
        `Wallet: ${holder.address.toLowerCase()}`,
        "Sign this only on that site. The signature never leaves your browser.",
    ].join("\n");
}

/** The file's key: HKDF-SHA256 over the signature's bytes, salted with the
 *  chain and the wallet, 32 bytes out. */
async function deriveKey(signature: Hex, holder: WitnessHolder): Promise<Hex> {
    const material = await crypto.subtle.importKey("raw", new Uint8Array(hexToBytes(signature)), "HKDF", false, ["deriveBits"]);
    const bits = await crypto.subtle.deriveBits(
        {
            name: "HKDF",
            hash: "SHA-256",
            salt: new TextEncoder().encode(`${holder.chainId}:${holder.address.toLowerCase()}`),
            info: new TextEncoder().encode(HOLDINGS_FILE_FORMAT),
        },
        material,
        256,
    );
    return toHex(new Uint8Array(bits));
}

/** The key, or the reason none is given: the wallet signs the message twice,
 *  and two different signatures are refused. */
export async function holdingsKeyFromWallet(
    signMessage: (message: string) => Promise<Hex>,
    holder: WitnessHolder,
    origin: string,
): Promise<{ key: Hex } | { refusal: string }> {
    const message = holdingsKeyMessage(holder, origin);
    const first = await signMessage(message);
    const second = await signMessage(message);
    if (!hexEqual(first, second)) {
        return { refusal: "This wallet gave two different signatures over the same message, so it could not open an encrypted file again. Use the plaintext export." };
    }
    return { key: await deriveKey(first, holder) };
}

/** The encrypted file: its format, its chain and wallet in the clear, and the
 *  ciphertext of `plaintext`. */
export async function sealHoldings(plaintext: string, key: Hex, holder: WitnessHolder): Promise<string> {
    return JSON.stringify({
        format: HOLDINGS_FILE_FORMAT,
        chainId: holder.chainId,
        address: holder.address.toLowerCase(),
        ciphertext: await wrapWithSharedSecret(plaintext, key),
    }, null, 2);
}

/** True when `text` names the encrypted format. */
export function isHoldingsFile(text: string): boolean {
    try {
        const parsed: unknown = JSON.parse(text);
        return !!parsed && typeof parsed === "object" && (parsed as { format?: unknown }).format === HOLDINGS_FILE_FORMAT;
    } catch {
        return false;
    }
}

/** The plaintext export inside an encrypted file, or the reason it is not
 *  opened: a file of another format, of another wallet or chain, or one the
 *  key does not open. */
export async function openHoldings(text: string, key: Hex, holder: WitnessHolder): Promise<{ plaintext: string } | { refusal: string }> {
    let file: { format?: unknown; chainId?: unknown; address?: unknown; ciphertext?: unknown };
    try {
        file = JSON.parse(text) as typeof file;
    } catch {
        return { refusal: "This file is not an encrypted export of private entries." };
    }
    if (!file || file.format !== HOLDINGS_FILE_FORMAT || typeof file.ciphertext !== "string") {
        return { refusal: "This file is not an encrypted export of private entries." };
    }
    if (file.chainId !== holder.chainId || typeof file.address !== "string" || !hexEqual(file.address, holder.address)) {
        return { refusal: "This file was exported by another wallet or on another chain." };
    }
    try {
        return { plaintext: await unwrapWithSharedSecret(file.ciphertext, key) };
    } catch {
        return { refusal: "This wallet's key does not open this file." };
    }
}
