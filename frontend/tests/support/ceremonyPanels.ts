/**
 * The panels that run a ceremony (address detail, content delivery) over the
 * real ceremony code, with the wallet and the chain stood in: the wallet is
 * whichever account a test connects with `connect`, and the chain is
 * `ceremony.chain`, which the attestation coordinator's stand-in writes to as
 * the coordinator does (the caller as attester, the content's hash as the
 * reference) and the indexer's stand-in reads by order. A test file stands in
 * the contracts and the transport itself.
 */
import { vi } from "vitest";
import { keccak256, type Hex } from "viem";
import type { PrivateKeyAccount } from "viem/accounts";
import { CHAIN_ID } from "./parties";
import { connectedWallet } from "./recordingChannel";
import { MEMBER_ACCOUNTS } from "./signedSealingKey";

export const SELLER_ACCOUNT = MEMBER_ACCOUNTS[1];
export const BUYER_ACCOUNT = MEMBER_ACCOUNTS[2];

export type Row = { orderHash: string; clauseId: string; stage: number; attester: string; contentRef: string; blockNumber: number; universe: "direct" };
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

/** Connects `account` for the next render. */
export const connect = (account: PrivateKeyAccount) => { ceremony.connected = connectedWallet(account); };

/** No wallet, an empty chain, no write recorded. */
export function resetCeremony() {
    ceremony.connected = undefined;
    ceremony.chain = [];
    ceremony.filed = [];
    ceremony.attesterOverride = undefined;
}

vi.mock("wagmi", () => {
    const publicClient = {};
    return {
        useAccount: () => ({ address: ceremony.connected?.address }),
        useWalletClient: () => ({ data: ceremony.connected ? { signMessage: ceremony.connected.signMessage, signTypedData: ceremony.connected.signTypedData } : undefined }),
        useChainId: () => CHAIN_ID,
        usePublicClient: () => publicClient,
    };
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
