/**
 * The signer's entrypoint, `src/signer/cli.ts`, run as a process: what it
 * refuses to start on, what it prints, where it puts its three files, and how
 * it ends. Each test starts the entrypoint itself under vite-node, so the
 * arguments, the environment and the signals are the real ones.
 */

import { describe, it, expect, afterEach } from "vitest";
import { spawn, type ChildProcess } from "node:child_process";
import * as net from "node:net";
import { createCipheriv, pbkdf2Sync } from "node:crypto";
import { createRequire } from "node:module";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { fileURLToPath } from "node:url";
import { keccak256, type Address, type Hex } from "viem";
import { privateKeyToAccount } from "viem/accounts";
import { signerHealth } from "../src/signer/account.js";
import { secp256k1 } from "@noble/curves/secp256k1";
import { hexToBytes } from "viem";
import { encodeBip32Path } from "../src/signer/ledger.js";

const CLI = fileURLToPath(new URL("../src/signer/cli.ts", import.meta.url));
const VITE_NODE = path.join(path.dirname(createRequire(import.meta.url).resolve("vite-node/package.json")), "vite-node.mjs");

const KEY = "0x59c6995e998f97a5a0044966f0945389dc9e86dae88c7a8412f4603b6b78690d" as Hex;
const WALLET = privateKeyToAccount(KEY).address;
const PASS = "correct horse battery staple";
const CORE = "0x1111111111111111111111111111111111111111" as Address;
const VERIFIER = "0x2222222222222222222222222222222222222222" as Address;
const TOKEN = "0x3333333333333333333333333333333333333333" as Address;

const RAW_POLICY = {
    chainId: 11155111,
    verifyingContracts: [CORE, VERIFIER],
    contracts: { [CORE]: ["0xaaaaaaaa"] },
    token: TOKEN,
    ceilings: { perAction: "2000000", perPeriod: "5000000", periodSecs: 86400 },
    egress: ["https://rpc.example"],
    rpcUrl: "https://rpc.example",
};

/** `KEY` sealed under `PASS` as a Web3 Secret Storage file. */
function keystoreFile() {
    const salt = Buffer.alloc(32, 7);
    const iv = Buffer.alloc(16, 9);
    const dk = pbkdf2Sync(PASS, salt, 1000, 32, "sha256");
    const cipher = createCipheriv("aes-128-ctr", dk.subarray(0, 16), iv);
    const ciphertext = Buffer.concat([cipher.update(Buffer.from(KEY.slice(2), "hex")), cipher.final()]);
    return {
        version: 3,
        crypto: {
            cipher: "aes-128-ctr",
            ciphertext: ciphertext.toString("hex"),
            cipherparams: { iv: iv.toString("hex") },
            kdf: "pbkdf2",
            kdfparams: { c: 1000, dklen: 32, prf: "hmac-sha256", salt: salt.toString("hex") },
            mac: keccak256(Buffer.concat([dk.subarray(16, 32), ciphertext])),
        },
    };
}

/** A fresh home with a policy file and a keystore file in it. */
function home(policy: unknown = RAW_POLICY) {
    const dir = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "signer-cli-")));
    const policyPath = path.join(dir, "policy.json");
    const keystorePath = path.join(dir, "keystore.json");
    fs.writeFileSync(policyPath, JSON.stringify(policy));
    fs.writeFileSync(keystorePath, JSON.stringify(keystoreFile()));
    return { dir, policyPath, keystorePath };
}

interface Running {
    child: ChildProcess;
    out: () => string;
    err: () => string;
    /** Resolves with the exit code once the process has ended. */
    ended: Promise<number | null>;
    /** Resolves once stdout holds `text`; rejects when the process ends first. */
    printed: (text: string) => Promise<void>;
}

const started: ChildProcess[] = [];
afterEach(() => {
    for (const child of started.splice(0)) if (child.exitCode === null) child.kill("SIGKILL");
});

function start(args: string[], opts: { home: string; passphrase?: string; stdin?: string; config?: string }): Running {
    const env: NodeJS.ProcessEnv = { ...process.env, HOME: opts.home };
    delete env.FIGARO_SIGNER_PASSPHRASE;
    if (opts.passphrase !== undefined) env.FIGARO_SIGNER_PASSPHRASE = opts.passphrase;
    const runner = opts.config ? [VITE_NODE, "--config", opts.config] : [VITE_NODE];
    const child = spawn(process.execPath, [...runner, CLI, ...args], { env, stdio: ["pipe", "pipe", "pipe"] });
    started.push(child);
    let out = "";
    let err = "";
    const waiting: Array<() => void> = [];
    child.stdout!.on("data", (d: Buffer) => { out += d.toString(); for (const w of waiting) w(); });
    child.stderr!.on("data", (d: Buffer) => { err += d.toString(); });
    const ended = new Promise<number | null>((resolve) => child.on("close", (code) => resolve(code)));
    if (opts.stdin !== undefined) child.stdin!.write(opts.stdin);
    const printed = (text: string) => new Promise<void>((resolve, reject) => {
        const check = () => { if (out.includes(text)) resolve(); };
        waiting.push(check);
        void ended.then(() => (out.includes(text) ? resolve() : reject(new Error(`ended before printing ${text}: ${out}${err}`))));
        check();
    });
    return { child, out: () => out, err: () => err, ended, printed };
}

/** Wait until the signer has printed its three lines and answers on its
 *  socket. The entrypoint sets its signal handlers right after it prints, so
 *  a reply shows they are set: a signal sent on the printed line alone can
 *  arrive first and end the process by the signal's default. */
async function ready(r: Running, socketPath: string): Promise<void> {
    await r.printed("window.jsonl\n");
    await signerHealth({ socketPath });
}

/** Run to the end; the exit code and both streams. */
async function run(args: string[], opts: { home: string; passphrase?: string; config?: string }) {
    const r = start(args, opts);
    const code = await r.ended;
    return { code, out: r.out(), err: r.err() };
}

describe("figaro-signer — what it refuses to start on", () => {
    it("refuses with no policy named", async () => {
        const h = home();
        const r = await run(["--keystore", h.keystorePath], { home: h.dir, passphrase: PASS });
        expect(r).toEqual({ code: 1, out: "", err: "figaro-signer: --policy <file> is required\n" });
    });

    it("refuses when no custody is named, and when both are", async () => {
        const h = home();
        const refusal = { code: 1, out: "", err: "figaro-signer: name one custody: --keystore <file> or --ledger\n" };
        expect(await run(["--policy", h.policyPath], { home: h.dir, passphrase: PASS })).toEqual(refusal);
        expect(await run(["--policy", h.policyPath, "--keystore", h.keystorePath, "--ledger"], { home: h.dir, passphrase: PASS })).toEqual(refusal);
    });

    it("refuses a malformed policy and lists each defect on its own line", async () => {
        const h = home({ ...RAW_POLICY, chainId: 0, rpcUrl: "" });
        const r = await run(["--policy", h.policyPath, "--keystore", h.keystorePath], { home: h.dir, passphrase: PASS });
        expect(r.code).toBe(1);
        expect(r.out).toBe("");
        const lines = r.err.split("\n");
        expect(lines[0]).toBe("figaro-signer: policy refused:");
        expect(lines.length).toBeGreaterThanOrEqual(4);
        expect(lines[lines.length - 1]).toBe("");
        for (const line of lines.slice(1, -1)) expect(line).toMatch(/^ {2}\S/);
        expect(fs.existsSync(path.join(h.dir, ".figaro-signer"))).toBe(false);
    });

    it("refuses a wrong passphrase by the keystore's own reason", async () => {
        const h = home();
        const r = await run(["--policy", h.policyPath, "--keystore", h.keystorePath], { home: h.dir, passphrase: "wrong" });
        expect(r.code).toBe(1);
        expect(r.out).toBe("");
        expect(r.err).toMatch(/^figaro-signer: keystore: .+\n$/);
    });

    it("refuses Ledger custody when the transport package is not installed, and names it", async () => {
        const h = home();
        const r = await run(["--policy", h.policyPath, "--ledger"], { home: h.dir });
        const name = "@ledgerhq/hw-transport-node-hid";
        expect(r).toEqual({
            code: 1, out: "",
            err: `figaro-signer: --ledger needs ${name} installed beside @figaro-protocol/sdk (npm install ${name})\n`,
        });
    });
});

describe("figaro-signer — a started signer", () => {
    const banner = (dir: string, socketPath = path.join(dir, "signer.sock")) =>
        `figaro-signer: operating ${WALLET}\n` +
        `  chain 11155111 · domains ${CORE}, ${VERIFIER}\n` +
        `  socket ${socketPath} · audit ${path.join(dir, "audit.jsonl")} · journal ${path.join(dir, "window.jsonl")}\n`;

    it("puts its three files in ~/.figaro-signer when no place is named, answers, and ends with 0 on SIGTERM", async () => {
        const h = home();
        const dir = path.join(h.dir, ".figaro-signer");
        const r = start(["--policy", h.policyPath, "--keystore", h.keystorePath], { home: h.dir, passphrase: PASS });
        await r.printed("journal ");
        await r.printed("window.jsonl\n");
        expect(r.out()).toBe(banner(dir));
        expect((await signerHealth({ socketPath: path.join(dir, "signer.sock") })).address).toBe(WALLET);
        r.child.kill("SIGTERM");
        expect(await r.ended).toBe(0);
        expect(r.err()).toBe("");
        await expect(signerHealth({ socketPath: path.join(dir, "signer.sock") })).rejects.toThrow();
    });

    it("takes --dir as its directory, and ends with 0 on SIGINT", async () => {
        const h = home();
        const dir = path.join(h.dir, "named");
        const r = start(["--keystore", h.keystorePath, "--dir", dir, "--policy", h.policyPath], { home: h.dir, passphrase: PASS });
        await ready(r, path.join(dir, "signer.sock"));
        expect(r.out()).toBe(banner(dir));
        expect(fs.existsSync(path.join(h.dir, ".figaro-signer"))).toBe(false);
        r.child.kill("SIGINT");
        expect(await r.ended).toBe(0);
        await expect(signerHealth({ socketPath: path.join(dir, "signer.sock") })).rejects.toThrow();
    });

    it("takes --socket as its socket and that socket's directory as its own, whatever --dir says", async () => {
        const h = home();
        const dir = path.join(h.dir, "by-socket");
        const socketPath = path.join(dir, "s.sock");
        const r = start(
            ["--policy", h.policyPath, "--keystore", h.keystorePath, "--dir", path.join(h.dir, "ignored"), "--socket", socketPath],
            { home: h.dir, passphrase: PASS },
        );
        await r.printed("window.jsonl\n");
        expect(r.out()).toBe(banner(dir, socketPath));
        expect((await signerHealth({ socketPath })).address).toBe(WALLET);
        expect(fs.existsSync(path.join(h.dir, "ignored"))).toBe(false);
        r.child.kill("SIGTERM");
        expect(await r.ended).toBe(0);
    });

    it("asks for the passphrase when the environment holds none, and never prints what is typed", async () => {
        const h = home();
        const r = start(["--policy", h.policyPath, "--keystore", h.keystorePath], { home: h.dir, stdin: `${PASS}\n` });
        await ready(r, path.join(h.dir, ".figaro-signer", "signer.sock"));
        const out = r.out();
        const dir = path.join(h.dir, ".figaro-signer");
        expect(out).toContain("keystore passphrase: ");
        expect(out).not.toContain(PASS);
        expect(out.endsWith("\n" + banner(dir))).toBe(true);
        r.child.kill("SIGTERM");
        expect(await r.ended).toBe(0);
    });

    it("prints nothing and refuses by one line when it cannot listen on its socket", async () => {
        const h = home();
        const socketPath = path.join(h.dir, "own", "s.sock");
        fs.mkdirSync(socketPath, { recursive: true, mode: 0o700 });
        const r = await run(["--policy", h.policyPath, "--keystore", h.keystorePath, "--socket", socketPath], { home: h.dir, passphrase: PASS });
        expect(r.code).toBe(1);
        expect(r.out).toBe("");
        expect(r.err).toMatch(/^figaro-signer: [^\n]+\n$/);
    });

    it("removes its socket when it ends", async () => {
        const h = home();
        const socketPath = path.join(h.dir, ".figaro-signer", "signer.sock");
        const r = start(["--policy", h.policyPath, "--keystore", h.keystorePath], { home: h.dir, passphrase: PASS });
        await ready(r, socketPath);
        expect(fs.existsSync(socketPath)).toBe(true);
        r.child.kill("SIGTERM");
        expect(await r.ended).toBe(0);
        expect(fs.existsSync(socketPath)).toBe(false);
    });

    it("ends only once an open connection has closed", async () => {
        const h = home();
        const socketPath = path.join(h.dir, ".figaro-signer", "signer.sock");
        const r = start(["--policy", h.policyPath, "--keystore", h.keystorePath], { home: h.dir, passphrase: PASS });
        await ready(r, socketPath);
        const conn = net.createConnection(socketPath);
        await new Promise<void>((resolve, reject) => { conn.once("connect", () => resolve()); conn.once("error", reject); });
        r.child.kill("SIGTERM");
        const first = await Promise.race([
            r.ended.then(() => "ended"),
            new Promise<string>((resolve) => setTimeout(() => resolve("still running"), 1500)),
        ]);
        expect(first).toBe("still running");
        conn.end();
        expect(await r.ended).toBe(0);
    });

    it("takes an empty passphrase from the environment as the passphrase, and does not ask", async () => {
        const h = home();
        const r = await run(["--policy", h.policyPath, "--keystore", h.keystorePath], { home: h.dir, passphrase: "" });
        expect(r.code).toBe(1);
        expect(r.out).toBe("");
        expect(r.err).toMatch(/^figaro-signer: keystore: /);
    });
});

describe("figaro-signer — Ledger custody, with a stand-in for the transport package", () => {
    const PACKAGE = "@ledgerhq/hw-transport-node-hid";

    /** Write `source` as the transport package's module, and a vite config
     *  that resolves the package's name to it; the config's path. */
    function transportPackage(dir: string, source: string): string {
        const modulePath = path.join(dir, "transport.mjs");
        const configPath = path.join(dir, "vite.config.mjs");
        fs.writeFileSync(modulePath, source);
        fs.writeFileSync(configPath, `export default { resolve: { alias: { ${JSON.stringify(PACKAGE)}: ${JSON.stringify(modulePath)} } } };\n`);
        return configPath;
    }

    /** A device that answers every request with `KEY`'s public key and
     *  address, and writes each APDU it is sent to `log`, one hex line each. */
    function device(log: string): string {
        const pub = secp256k1.getPublicKey(hexToBytes(KEY), false);
        const addr = new TextEncoder().encode(WALLET.slice(2));
        const reply = Buffer.from([pub.length, ...pub, addr.length, ...addr, 0x90, 0x00]).toString("hex");
        return [
            `import fs from "node:fs";`,
            `const exchange = async (apdu) => {`,
            `    fs.appendFileSync(${JSON.stringify(log)}, Buffer.from(apdu).toString("hex") + "\\n");`,
            `    return Buffer.from(${JSON.stringify(reply)}, "hex");`,
            `};`,
            `export default { create: async () => ({ exchange }) };`,
        ].join("\n");
    }

    const pathSent = (log: string) => fs.readFileSync(log, "utf-8").split("\n")[0].slice(10);
    const hexOf = (p: string) => Buffer.from(encodeBip32Path(p)).toString("hex");

    it("refuses a package with no default export, and one whose default opens nothing", async () => {
        for (const source of ["export const other = 1;\n", "export default {};\n"]) {
            const h = home();
            const config = transportPackage(h.dir, source);
            const r = await run(["--policy", h.policyPath, "--ledger"], { home: h.dir, config });
            expect(r).toEqual({ code: 1, out: "", err: `figaro-signer: ${PACKAGE} has no default transport to open\n` });
        }
    });

    it("operates the device's address at the default path", async () => {
        const h = home();
        const log = path.join(h.dir, "apdus.log");
        const config = transportPackage(h.dir, device(log));
        const r = start(["--policy", h.policyPath, "--ledger"], { home: h.dir, config });
        await r.printed("window.jsonl\n");
        expect(r.out().split("\n")[0]).toBe(`figaro-signer: operating ${WALLET}`);
        expect(pathSent(log)).toBe(hexOf("m/44'/60'/0'/0/0"));
        expect((await signerHealth({ socketPath: path.join(h.dir, ".figaro-signer", "signer.sock") })).address).toBe(WALLET);
        r.child.kill("SIGTERM");
        expect(await r.ended).toBe(0);
    });

    it("asks the device for the path --hd-path names, and refuses an empty one", async () => {
        const h = home();
        const log = path.join(h.dir, "apdus.log");
        const config = transportPackage(h.dir, device(log));
        const r = start(["--policy", h.policyPath, "--ledger", "--hd-path", "m/44'/60'/7'/0/3"], { home: h.dir, config });
        await ready(r, path.join(h.dir, ".figaro-signer", "signer.sock"));
        expect(pathSent(log)).toBe(hexOf("m/44'/60'/7'/0/3"));
        r.child.kill("SIGTERM");
        expect(await r.ended).toBe(0);

        const empty = await run(["--policy", h.policyPath, "--ledger", "--hd-path", ""], { home: h.dir, config });
        expect(empty.code).toBe(1);
        expect(empty.err).toContain("starts with m/");
    });
});
