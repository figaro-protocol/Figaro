/**
 * What the signer's tests start from: the wallet the signer holds, the
 * contracts and the token its policy names, the policy itself, and a refused
 * verdict. The chain is Sepolia, apart from the local chain the other tests
 * name, so a signature for one is seen not to pass on the other. The
 * addresses are ordered: the Core below the verifier below the token.
 */
import { createCipheriv, pbkdf2Sync, scryptSync } from "node:crypto";
import * as fs from "node:fs";
import * as net from "node:net";
import * as os from "node:os";
import * as path from "node:path";
import { secp256k1 } from "@noble/curves/secp256k1";
import { hexToBytes, keccak256 } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import type { KeystoreV3 } from "../src/signer/keystore.js";
import {
    APPROVE_SELECTOR, createSignerDaemon, evaluateTypedData, resolveSignerPaths, validatePolicy,
    type SignerDaemonOptions, type SignerPolicy,
} from "../src/signer/index.js";
import { buildCommitment, buildDomain } from "../src/commitments.js";
import { ANVIL_KEYS } from "../../test/fixtures/anvilAccounts.js";
import { SEPOLIA_CHAIN_ID } from "./parties.js";
import { word } from "./hex.js";

type Address = `0x${string}`;
type Hex = `0x${string}`;

/** The key the signer holds, and its wallet. */
export const KEY: Hex = ANVIL_KEYS[1];
export const WALLET = privateKeyToAccount(KEY).address;

export const SIGNER_CHAIN_ID = SEPOLIA_CHAIN_ID;
export const CORE: Address = "0x1111111111111111111111111111111111111111";
export const VERIFIER: Address = "0x2222222222222222222222222222222222222222";
export const TOKEN: Address = "0x3333333333333333333333333333333333333333";
/** The wallet a gate is asked about, where no test needs its key. */
export const ME: Address = "0x7777777777777777777777777777777777777777";
/** An account that is not the signer's wallet. */
export const OTHER_KEY: Hex = ANVIL_KEYS[2];
export const OTHER = privateKeyToAccount(OTHER_KEY).address;
/** A selector that stands for the Core's commit. */
export const COMMIT_SELECTOR: Hex = "0xaaaaaaaa";

/** The overrides of a policy in which the Core alone verifies and is the one contract allowlisted. */
export const CORE_ONLY = { verifyingContracts: [CORE], contracts: { [CORE]: [COMMIT_SELECTOR] } };

/** The call data of a commit, as far as the gate reads it. */
export const COMMIT_DATA: Hex = `${COMMIT_SELECTOR}00`;
/** A commit call on the Core, as the gate evaluates one. */
export const COMMIT_CALL = { to: CORE, data: COMMIT_DATA, value: 0n, gas: 100_000n, maxFeePerGas: 10n, chainId: SIGNER_CHAIN_ID };
/** `COMMIT_CALL` as a complete EIP-1559 transaction, as a wallet client hands
 *  one to the signer. */
export const COMMIT_TX = { ...COMMIT_CALL, maxPriorityFeePerGas: 1n, nonce: 0, type: "eip1559" as const };

/** A policy document as an operator writes it: token ceilings and no ETH. */
export const RAW_POLICY = {
    chainId: SIGNER_CHAIN_ID,
    verifyingContracts: [CORE, VERIFIER],
    contracts: {
        [CORE]: [COMMIT_SELECTOR],
        [TOKEN]: [APPROVE_SELECTOR],
    },
    token: TOKEN,
    ceilings: { perAction: "2000000", perPeriod: "5000000", periodSecs: 86400 },
    egress: ["https://rpc.example"],
    rpcUrl: "https://rpc.example",
};

/** The ceilings of a policy that grants ETH as well: every transaction spends some on its fee. */
export const NATIVE_CEILINGS = { ...RAW_POLICY.ceilings, perActionNative: "2000000", perPeriodNative: "5000000" };

/** `RAW_POLICY` with `overrides`, as `validatePolicy` reads it. Throws, with
 *  the reader's errors, when the document is refused. */
export function policy(overrides: Record<string, unknown> = {}): SignerPolicy {
    const r = validatePolicy({ ...RAW_POLICY, ...overrides });
    if (!r.ok) throw new Error(r.errors.join("; "));
    return r.policy;
}

/** The checkout hash and the deadline of the orders the wallet signs, and the id of a process. */
export const CHECKOUT_HASH: Hex = `0x${"11".repeat(32)}`;
export const COMMIT_DEADLINE = 9_999_999_999n;
export const PROCESS: Hex = `0x${"ab".repeat(32)}`;

/** The typed data of a root order the wallet signs as buyer, under the Core's
 *  domain: its bond is 2 × 500,000, within the policy's ceiling for one act. */
export const commitmentTypedData = (salt = 7n) => buildCommitment({
    processId: word(0),
    buyer: WALLET, seller: OTHER, token: TOKEN,
    payment: 500_000n, runningTotal: 500_000n,
    checkoutHash: CHECKOUT_HASH,
    salt, commitDeadline: COMMIT_DEADLINE,
}, buildDomain(SIGNER_CHAIN_ID, CORE)).typedData;

/** A period in which nothing was spent yet. */
export const NOTHING_SPENT = { token: 0n, native: 0n };

/** The gate's decision on what `ME` is asked to sign under the Core's domain, or `verifyingContract`'s. */
export const evaluateUnderCore = (p: SignerPolicy, primaryType: string, message: Record<string, unknown>, spent = NOTHING_SPENT, verifyingContract: Address = CORE) =>
    evaluateTypedData(p, ME, { domain: { chainId: SIGNER_CHAIN_ID, verifyingContract }, primaryType, message }, spent);

/** The gate's verdict for a request refused with `reason`: nothing at risk. */
export const refusal = (reason: string) => ({ allow: false, risk: { token: 0n, native: 0n }, reason });

/** A fresh signer directory under the temp directory, and its three files as
 *  the signer resolves them. Keep `prefix` short: a socket's path is bounded. */
export function freshSignerDir(prefix: string) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
    return { dir, ...resolveSignerPaths({ dir }, os.homedir()) };
}

/** A listening daemon in a fresh directory, with its three files' paths. It
 *  holds `KEY`, unless `opts` gives it a custody, and its simulation reports
 *  no revert, unless `opts` says otherwise. The caller closes it. */
export async function standDaemon(opts: Partial<SignerDaemonOptions> & Pick<SignerDaemonOptions, "policy">) {
    const { dir, ...files } = freshSignerDir("signer-d-");
    const daemon = createSignerDaemon({
        ...(opts.custody ? {} : { privateKey: KEY }), ...files, simulate: async () => ({ reverted: false }), ...opts,
    });
    await daemon.listen();
    return { dir, ...files, daemon };
}

/** One reply line of the signer's socket. */
export type Reply = { id: number; ok: boolean; result?: Record<string, unknown>; error?: string };

/** Write each piece to the socket in turn and collect the reply lines. Ends
 *  when `want` replies have come, when the daemon closes the connection, or
 *  after `waitMs` with no further reply. With `pastEnd`, the client goes on
 *  writing after the daemon has closed its side, and ends on the time alone. */
export function converse(socketPath: string, pieces: string[], want: number, waitMs = 4000, pastEnd = false): Promise<{ replies: Reply[]; closed: boolean }> {
    return new Promise((resolve, reject) => {
        const conn = net.connect({ path: socketPath, allowHalfOpen: pastEnd });
        let closed = false;
        const replies: Reply[] = [];
        let buf = "";
        let done = false;
        const finish = (byEnd: boolean) => {
            if (done) return;
            done = true;
            clearTimeout(timer);
            conn.destroy();
            resolve({ replies, closed: closed || byEnd });
        };
        const timer = setTimeout(() => finish(false), waitMs);
        conn.on("connect", () => {
            void (async () => {
                for (const piece of pieces) {
                    if (done || conn.destroyed || conn.writableEnded) return;
                    await new Promise<void>((written) => conn.write(piece, () => written()));
                    await new Promise((r) => setTimeout(r, 30));
                }
            })();
        });
        conn.on("data", (chunk) => {
            buf += chunk.toString("utf-8");
            let nl: number;
            while ((nl = buf.indexOf("\n")) >= 0) {
                replies.push(JSON.parse(buf.slice(0, nl)) as Reply);
                buf = buf.slice(nl + 1);
            }
            if (replies.length >= want) finish(false);
        });
        conn.on("end", () => { closed = true; if (!pastEnd) finish(true); });
        conn.on("error", (e: NodeJS.ErrnoException) => (e.code === "EPIPE" || e.code === "ECONNRESET" ? finish(true) : reject(e)));
    });
}

// ── Keystore files ──────────────────────────────────────────────────────────

/** The passphrase the keystore tests seal under. */
export const PASS = "open sesame";

const SALT = Buffer.from("5a".repeat(32), "hex");
const IV = Buffer.from("1b".repeat(16), "hex");

export type KeystoreCrypto = NonNullable<KeystoreV3["crypto"]>;

/** Seal `plain` under `dk` as a Web3 Secret Storage file does. */
function seal(dk: Buffer, plain: Buffer, kdf: string, kdfparams: Record<string, unknown>, iv = IV): KeystoreCrypto {
    const cipher = createCipheriv("aes-128-ctr", dk.subarray(0, 16), iv);
    const ciphertext = Buffer.concat([cipher.update(plain), cipher.final()]);
    return {
        cipher: "aes-128-ctr",
        ciphertext: ciphertext.toString("hex"),
        cipherparams: { iv: iv.toString("hex") },
        kdf,
        kdfparams,
        mac: keccak256(Buffer.concat([dk.subarray(16, 32), ciphertext])),
    };
}

/** `plain` sealed under `passphrase`, the key derived by PBKDF2. */
export function sealPbkdf2(plain: Buffer, passphrase: string, dklen = 32): KeystoreCrypto {
    const dk = pbkdf2Sync(passphrase, SALT, 1000, dklen, "sha256");
    return seal(dk, plain, "pbkdf2", { c: 1000, dklen, prf: "hmac-sha256", salt: SALT.toString("hex") });
}

/** `plain` sealed under `passphrase`, the key derived by scrypt. `salt` and
 *  `iv` are fixed unless a test passes its own. */
export function sealScrypt(plain: Buffer, passphrase: string, n: number, r: number, dklen = 32, salt = SALT, iv = IV): KeystoreCrypto {
    const dk = scryptSync(passphrase, salt, dklen, { N: n, r, p: 1, maxmem: 256 * n * r });
    return seal(dk, plain, "scrypt", { n, r, p: 1, dklen, salt: salt.toString("hex") }, iv);
}

// ── A Ledger's replies ──────────────────────────────────────────────────────

/** The path the Ledger custody asks for when none is named. */
export const LEDGER_PATH = "m/44'/60'/0'/0/0";

/** The status word of a request the device carried out. */
export const STATUS_OK = [0x90, 0x00];

/** The uncompressed public key of `key`, as the device sends it. */
export const publicKeyOf = (key: Hex) => secp256k1.getPublicKey(hexToBytes(key), false);

/** A GET_ETH_PUBLIC_ADDRESS reply: the key, the address as text, then whatever follows it. */
export const addressReply = (pub: Uint8Array, addrText: string, trailing: number[] = []) =>
    new Uint8Array([pub.length, ...pub, addrText.length, ...new TextEncoder().encode(addrText), ...trailing, ...STATUS_OK]);
