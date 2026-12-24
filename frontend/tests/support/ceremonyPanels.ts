/**
 * The panels that run a ceremony (address detail, content delivery) over the
 * real ceremony code, with the wallet and the chain stood in: the wallet is
 * whichever account a test connects with `connect`, and the chain is
 * `ceremony.chain`, which the attestation coordinator's stand-in writes to as
 * the coordinator does (the caller as attester, the content's hash as the
 * reference) and the indexer's stand-in reads by order. A test file stands in
 * the contracts and the transport itself. `request` and `sellerAsksBuyerSends`
 * are the steps of the address ceremony every transport is walked through.
 */
import type React from "react";
import { expect, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { keccak256, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { CHAIN_ID } from "./parties";
import { connectedWallet } from "./recordingChannel";
import { MEMBER_ACCOUNTS } from "./signedSealingKey";

export const SELLER_ACCOUNT = MEMBER_ACCOUNTS[1];
export const BUYER_ACCOUNT = MEMBER_ACCOUNTS[2];

export type Row = { orderHash: string; clauseId: string; stage: number; attester: string; contentRef: string; blockNumber: number; universe: "direct" | "batch" };
export type Filed = { role: string; orderHash: string; clauseId: string; stage: number; content: Hex };

export const ceremony = {
    /** The wallet connected in the page under render. */
    connected: undefined as undefined | ReturnType<typeof connectedWallet>,
    /** The attestations the chain holds. */
    chain: [] as Row[],
    /** Every attestation write the panels made. */
    filed: [] as Filed[],
    /** The wallet the chain records as attester; the connected wallet when unset. */
    attesterOverride: undefined as string | undefined,
};

/** Connects `account` for the next render; no wallet when none is given. */
export const connect = (account: PrivateKeyAccount | undefined) => { ceremony.connected = account && connectedWallet(account); };

/** No wallet, an empty chain, no write recorded. */
export function resetCeremony() {
    ceremony.connected = undefined;
    ceremony.chain = [];
    ceremony.filed = [];
    ceremony.attesterOverride = undefined;
}

vi.mock("wagmi", async () => {
    const publicClient = {};
    return (await import("./wagmiMock")).wagmiMock({ address: () => ceremony.connected?.address, client: () => publicClient, chainId: CHAIN_ID }, {
        useWalletClient: () => ({ data: ceremony.connected ? { signMessage: ceremony.connected.signMessage, signTypedData: ceremony.connected.signTypedData } : undefined }),
    });
});
vi.mock("@/lib/core/attestationIndexer", () => ({
    getAttestationsByOrder: async (_id: number, orderHash: string) =>
        ceremony.chain.filter((row) => row.orderHash.toLowerCase() === orderHash.toLowerCase()),
}));
vi.mock("@/lib/core/useAttestationCoordinatorActions", () => ({
    useAttestationCoordinatorActions: () => ({
        submitAttestation: async (role: string, a: { orderHash: string; clauseId: string; stage: number; content: Hex }) => {
            ceremony.filed.push({ role, orderHash: a.orderHash, clauseId: a.clauseId, stage: a.stage, content: a.content });
            ceremony.chain.push({
                orderHash: a.orderHash, clauseId: a.clauseId, stage: a.stage,
                attester: ceremony.attesterOverride ?? ceremony.connected!.address,
                contentRef: keccak256(a.content), blockNumber: 10 + ceremony.chain.length, universe: "direct",
            });
        },
    }),
}));

/** Clicks a panel's request control once it is enabled, waits for its waiting line, and leaves the page. */
export async function request(testId: string, waitingFor: RegExp) {
    const button = await screen.findByTestId(testId);
    await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
    await act(async () => { fireEvent.click(button); });
    await waitFor(() => expect(screen.getByTestId(testId).textContent).toMatch(waitingFor));
    cleanup();
}

/** The address ceremony up to the buyer's send: the seller asks on its page, then the buyer types "Ada Door", "12 Canal Street" and sends on its own. */
export async function sellerAsksBuyerSends(panel: () => React.ReactElement) {
    connect(SELLER_ACCOUNT);
    render(panel());
    await request("interaction-address-request", /waiting for the buyer/i);

    connect(BUYER_ACCOUNT);
    render(panel());
    const send = await screen.findByTestId("interaction-address-send", undefined, { timeout: 5000 });
    fireEvent.change(screen.getByTestId("interaction-address-name"), { target: { value: "Ada Door" } });
    fireEvent.change(screen.getByTestId("interaction-address-street"), { target: { value: "12 Canal Street" } });
    await act(async () => { fireEvent.click(send); });
    await screen.findByTestId("interaction-address-sent", undefined, { timeout: 5000 });
    cleanup();
}
