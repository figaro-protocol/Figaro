/**
 * TokenContractPanel — what the bond token's own contract can do, shown
 * before a party signs. It renders the SDK's `readTokenReport` through
 * `useTokenContractRead`; here that hook is stood in for, so each state of
 * the read is set by the test:
 *
 * - each degree the SDK gives (fact, guess, not determined), with what backs
 *   it and the block it was read at;
 * - a not-determined property whose reason is an RPC failure says the
 *   network could not be read; any other reason is shown as the SDK gives it;
 * - a read that reached no block: the one failed-read line;
 * - a read in flight: the loading line;
 * - no finding: the sentence that lists the five properties read and says
 *   that this is no statement that the token has none;
 * - no token picked: nothing.
 *
 * The probe of the simulated transfer is the signing party's own wallet and
 * its own order's pull, and only once its balance is read and holds it.
 */
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { TOKEN } from "../support/parties";
import { render, screen } from "@testing-library/react";
import type { TokenFinding, TokenReport } from "@figaro-protocol/sdk";
import { FAILED, PENDING, present, type NetworkRead } from "@/lib/shared/networkRead";

const HOLDER = `0x${"cd".repeat(20)}` as `0x${string}`;
const IMPL = `0x${"1f".repeat(20)}`;

const m = vi.hoisted(() => ({
    read: { status: "pending" } as unknown,
    balance: { status: "present", value: 10n ** 30n } as unknown,
    calls: [] as { token: unknown; probe: unknown; ready: unknown }[],
}));

vi.mock("wagmi", async () => (await import("../support/wagmiMock")).wagmiMock());
vi.mock("@/lib/core/useTokenContractRead", () => ({
    useTokenContractRead: (token: unknown, probe: unknown, ready: unknown) => {
        m.calls.push({ token, probe, ready });
        return m.read;
    },
}));
vi.mock("@/lib/core/useTokenBalance", () => ({ default: () => ({ read: m.balance, refetch: () => undefined }) }));
vi.mock("@/lib/core/useTokenDecimals", async () => (await import("../support/tokenDecimalsMock")).tokenDecimalsMock(6));
vi.mock("@/hooks/useTokenSymbol", () => ({ useTokenSymbol: () => ({ data: "TKN" }) }));

import { TokenContractPanel } from "@/components/runtime/TokenContractPanel";

/** Words the panel never shows, in any state: no verdict on a token, no
 *  "report" (an attestation in Figaro), no "currency", no bare record. */
const NEVER = /\bsafe\b|verified|trusted|audited|\bscore|currency|\breport|\brecord\b/i;

function report(findings: TokenFinding[]): NetworkRead<TokenReport> {
    return present({ token: TOKEN, block: 1234n, findings, truthBoundary: "composition-derived" });
}

function renderPanel(props: Partial<React.ComponentProps<typeof TokenContractPanel>> = {}) {
    return render(
        <TokenContractPanel token={TOKEN} holder={HOLDER} amount={2_000_000n} path="direct" testId="tc" {...props} />,
    );
}

afterEach(() => {
    m.read = PENDING;
    m.balance = { status: "present", value: 10n ** 30n };
    m.calls = [];
});

describe("TokenContractPanel — each degree of a finding", () => {
    it("fact: an upgrade storage slot and a pause function, each with what backs it, and the block", () => {
        m.read = report([
            {
                property: "upgrade", certainty: "fact", standard: "eip1967-implementation",
                storageKey: `0x${"36".repeat(32)}`, value: `0x${"00".repeat(12)}${"1f".repeat(20)}`,
                backedBy: "eth_getStorageAt at block 1234 is non-zero",
            },
            { property: "pause", certainty: "fact", paused: false, backedBy: "eth_call paused() answered false" },
        ]);
        const { container } = renderPanel();
        const upgrade = screen.getByTestId("tc-finding-upgrade-fact");
        expect(upgrade.textContent).toContain("Upgrade (fact)");
        expect(upgrade.textContent).toContain(`EIP-1967 implementation storage slot is set to ${IMPL}`);
        expect(upgrade.textContent).toContain("eth_getStorageAt at block 1234 is non-zero");
        const pause = screen.getByTestId("tc-finding-pause-fact");
        expect(pause.textContent).toContain("has a paused() function, and it answers false at this block");
        expect(pause.textContent).toContain("the whole process stays open with every bond locked");
        expect(pause.textContent).toContain("eth_call paused() answered false");
        expect(screen.getByTestId("tc-block").textContent).toContain("Read at block 1234.");
        expect(container.textContent).not.toMatch(NEVER);
    });

    it("fact: a part kept from the transferFrom the Core pulls with, stated against the commit it refuses", () => {
        m.read = report([{
            property: "fee-on-transfer", certainty: "fact", leg: "transferFrom",
            amount: 2_000_000n, received: 1_990_000n, backedBy: "eth_simulateV1 at block 1234",
        }]);
        renderPanel();
        const line = screen.getByTestId("tc-finding-fee-on-transfer-fact").textContent ?? "";
        expect(line).toContain("Takes a part of a transfer (fact)");
        expect(line).toContain("a simulated transferFrom of 2 TKN delivered 1.99 TKN");
        expect(line).toContain("a commit in this token is refused");
    });

    it("fact: a call to an account's code on a transfer, by each way the SDK read it", () => {
        m.read = report([
            { property: "holder-call", certainty: "fact", how: "erc777", implementer: TOKEN, backedBy: "eth_call getInterfaceImplementer" },
            { property: "holder-call", certainty: "fact", how: "code-ran", leg: "transfer", party: "recipient", backedBy: "eth_simulateV1 at block 1234" },
            { property: "holder-call", certainty: "fact", how: "depends-on-code", leg: "transferFrom", backedBy: "eth_simulateV1 at block 1234" },
        ]);
        const { container } = renderPanel();
        const [declared, ran, depends] = screen.getAllByTestId("tc-finding-holder-call-fact").map((e) => e.textContent ?? "");
        expect(declared).toContain("Calls an account's code on a transfer (fact)");
        expect(declared).toContain(`the ERC-1820 registry names ${TOKEN} as this token's ERC-777 implementer`);
        expect(ran).toContain("a simulated transfer ran code set at the account they reached.");
        expect(depends).toContain("a simulated transferFrom went through with no code at the sender and the recipient, and was refused with code set at them: it reverted or answered false.");
        for (const line of [declared, ran, depends]) {
            expect(line).toContain("a party's own code can refuse a transfer of this token");
            expect(line).toContain("the whole process stays open with every bond locked");
        }
        expect(container.textContent).not.toMatch(NEVER);
    });

    it("guess: a blocklist function, named as a name and not as what it does", () => {
        m.read = report([{
            property: "blocklist", certainty: "guess", signature: "isBlacklisted(address)", selector: "0xfe575a87",
            foundIn: TOKEN, answer: false, answeredFor: HOLDER,
            backedBy: "the selector 0xfe575a87 is pushed in the code",
        }]);
        const { container } = renderPanel({ path: "batch" });
        const line = screen.getByTestId("tc-finding-blocklist-guess").textContent ?? "";
        expect(line).toContain("Blocklist (guess)");
        expect(line).toContain("the contract names isBlacklisted(address).");
        expect(line).toContain(`It answered false for ${HOLDER}.`);
        expect(line).toContain("A function's name is not what it does.");
        expect(line).toContain("a batch that carries the transfer reverts whole");
        expect(line).toContain("the selector 0xfe575a87 is pushed in the code");
        expect(container.textContent).not.toMatch(NEVER);
    });

    it("not determined: an RPC failure is the network not read; another reason is shown as the SDK gives it", () => {
        m.read = report([
            { property: "pause", certainty: "not-determined", reason: "paused() could not be called: HTTP request failed", readFailed: true },
            { property: "blocklist", certainty: "not-determined", reason: "isFrozen(address) could not be called: invalid opcode: INVALID", readFailed: false },
            { property: "fee-on-transfer", certainty: "not-determined", reason: "the transferFrom leg could not be simulated: the node does not serve eth_simulateV1", readFailed: false },
        ]);
        renderPanel();
        const [pause, blocklist, fee] = screen.getAllByTestId(/^tc-finding-.*-not-determined$/).map((e) => e.textContent ?? "");
        expect(pause).toBe("Pause (not determined): the network could not be read: paused() could not be called: HTTP request failed.");
        expect(fee).toBe("Takes a part of a transfer (not determined): the transferFrom leg could not be simulated: the node does not serve eth_simulateV1.");
        expect(blocklist).toBe("Blocklist (not determined): isFrozen(address) could not be called: invalid opcode: INVALID.");
        expect(fee).not.toMatch(/network could not be read/);
    });
});

describe("TokenContractPanel — the read's states", () => {
    it("a read that reached no block: the one failed-read line, no finding", () => {
        m.read = FAILED;
        const { container } = renderPanel();
        expect(screen.getByTestId("tc-read-failed").textContent)
            .toBe("The network could not be read for this token's contract, so nothing is shown here.");
        expect(screen.queryByTestId("tc-findings")).toBeNull();
        expect(screen.queryByTestId("tc-block")).toBeNull();
        expect(container.textContent).not.toMatch(NEVER);
    });

    it("a read in flight: the loading line, and nothing else for the read's place", () => {
        m.read = PENDING;
        renderPanel();
        expect(screen.getByTestId("tc-loading").textContent).toBe("Reading this token's contract…");
        expect(screen.queryByTestId("tc-findings")).toBeNull();
        expect(screen.queryByTestId("tc-read-failed")).toBeNull();
        expect(screen.queryByTestId("tc-empty")).toBeNull();
    });

    it("no finding: the five properties read, no statement that the token has none, and the rebase not read", () => {
        m.read = report([]);
        const { container } = renderPanel();
        const empty = screen.getByTestId("tc-empty").textContent ?? "";
        expect(empty).toContain("The reads found none of these five: an upgrade storage location set, a paused() function, a part kept from a transfer, a blocklist function, a call to an account's code on a transfer.");
        expect(empty).toContain("That is not a statement that the token has none.");
        expect(empty).toContain("A rebase is not read.");
        expect(screen.getByTestId("tc-block").textContent).toContain("Read at block 1234.");
        expect(container.textContent).not.toMatch(NEVER);
    });

    it("no token picked: nothing, and no read started", () => {
        const { container } = renderPanel({ token: undefined });
        expect(container.textContent).toBe("");
        expect(m.calls.every((c) => c.token === undefined)).toBe(true);
    });

    it("the intro says what the read is and leaves the signature to the party", () => {
        renderPanel();
        expect(screen.getByTestId("tc-intro").textContent).toBe(
            "This page reads the token's own contract on the chain before you sign. It is one builder's tool and a reading at one block: it finds what its reads can find, and it does not judge the token. FigaroCore adds no power over the token and removes none its contract gives. Whether to sign is your decision.",
        );
    });
});

describe("TokenContractPanel — the simulated transfer's holder and amount", () => {
    it("the wallet holds the amount: the probe is the party's own wallet and its order's pull, stated beside the block", () => {
        m.read = report([]);
        renderPanel();
        expect(m.calls.at(-1)).toEqual({ token: TOKEN, probe: { holder: HOLDER, amount: 2_000_000n }, ready: true });
        expect(screen.getByTestId("tc-block").textContent).toContain(
            "The transfer was simulated from your wallet with 2 TKN, what your order pulls at commit. Nothing was sent.",
        );
    });

    it("on the batch path the panel says the full amount was measured, not the net", () => {
        m.read = report([]);
        renderPanel({ path: "batch" });
        expect(screen.getByTestId("tc-block").textContent).toContain("the simulation measured the full amount, not the net.");
    });

    it("the wallet does not yet hold the amount: no probe, and the property says why it was not measured", () => {
        m.balance = { status: "present", value: 1n };
        m.read = report([{ property: "fee-on-transfer", certainty: "not-determined", reason: "no holder and amount were named to simulate a transfer with", readFailed: false }]);
        renderPanel();
        expect(m.calls.at(-1)).toEqual({ token: TOKEN, probe: undefined, ready: true });
        expect(screen.getByTestId("tc-finding-fee-on-transfer-not-determined").textContent).toBe(
            "Takes a part of a transfer (not determined): not measured, because your wallet does not yet hold 2 TKN of this token, and the simulation moves only what the wallet holds.",
        );
    });

    it("the balance read is in flight: the read waits for it", () => {
        m.balance = PENDING;
        renderPanel();
        expect(m.calls.at(-1)).toEqual({ token: TOKEN, probe: undefined, ready: false });
    });

    it("no wallet: no probe, and the SDK's reason for the property stands", () => {
        m.read = report([{ property: "fee-on-transfer", certainty: "not-determined", reason: "no holder and amount were named to simulate a transfer with", readFailed: false }]);
        renderPanel({ holder: undefined });
        expect(m.calls.at(-1)).toEqual({ token: TOKEN, probe: undefined, ready: true });
        expect(screen.getByTestId("tc-finding-fee-on-transfer-not-determined").textContent).toBe(
            "Takes a part of a transfer (not determined): no holder and amount were named to simulate a transfer with.",
        );
        expect(screen.queryByText(/simulated from your wallet/)).toBeNull();
    });
});
