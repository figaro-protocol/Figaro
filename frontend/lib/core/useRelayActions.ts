"use client";

/**
 * useRelayActions — the batch path's acts, signed in the wallet and sent to a
 * relay: a commit, a resolve and an attestation.
 *
 * Every signature is made under the batch verifier's EIP-712 domain
 * (`buildDomain(chainId, FigaroBatchVerifier)`), never FigaroCore's: the
 * wallet's prompt names the verifier as its verifying contract. The typed
 * data and the wire are the SDK's (`RESOLVE_PROCESS_TYPES`,
 * `batchAttestationTypedData`, `SequencerClient`); nothing
 * here writes to the chain. A relay's answer is an operation id: the act is
 * with the relay and not yet on the chain, and the order's readers show it
 * once its batch lands.
 */
import { useCallback } from "react";
import { useChainId, useSignTypedData } from "wagmi";
import { RESOLVE_PROCESS_TYPES, buildDomain, type Commitment } from "@figaro-protocol/sdk";
import {
    batchAttestationTypedData,
    type BatchAttestation,
    type SequencerClient,
    type SequencerPayment,
} from "@figaro-protocol/sdk/agent";
import { pathContract } from "@/lib/core/signedCommitment";
import type { PartyRole } from "@/lib/core/walletProcessQueries";

/** A relay that passed the check against the chain (`checkRelay`). */
export interface KnownRelay {
    url: string;
    client: SequencerClient;
    /** The verifier the relay lands its batches at, as the check read it:
     *  the live one, or one the deployment replaced when the relay was
     *  checked for a process that verifier holds. Every act sent through the
     *  relay is signed under this verifier's domain. Absent, the live one. */
    batchVerifier?: `0x${string}`;
}

/** The verifier `relay`'s acts are signed for: the one it was checked
 *  against, else the deployment's live verifier. */
function relayVerifier(relay: KnownRelay): `0x${string}` {
    return relay.batchVerifier ?? pathContract("batch");
}

/** What a relay answered for one act: the act is with the relay, under this
 *  operation id, and not yet on the chain. */
export interface RelayReceipt {
    act: "commit" | "resolve" | "attest";
    operationId: number;
    relayUrl: string;
    /** A commit's `commitDeadline`: a batch can carry it until then. */
    commitDeadline?: bigint;
}

/** The refusal when no relay that passes the check is known. */
const NO_CHECKED_RELAY =
    "No relay that passes the check against this deployment's batch verifier is known, so nothing was signed or sent.";

export function useRelayActions(relay: KnownRelay | null) {
    // The page's chain: the domain binds each signature to it.
    const chainId = useChainId();
    const { signTypedDataAsync } = useSignTypedData();

    const known = useCallback((): KnownRelay => {
        if (!relay) throw new Error(NO_CHECKED_RELAY);
        return relay;
    }, [relay]);


    /** The buyer's resolve: `ResolveProcess(processId, runningTotal)` signed
     *  under the verifier's domain, at the process's cumulative value (every
     *  order is active until the resolve, so the largest running total).
     *  `commitments` are the orders as signed. */
    const resolveProcess = useCallback(async (processId: `0x${string}`, commitments: Commitment[]): Promise<RelayReceipt> => {
        const relay = known();
        const { url, client } = relay;
        const runningTotal = commitments.reduce((max, c) => (c.runningTotal > max ? c.runningTotal : max), 0n);
        const buyerSig = await signTypedDataAsync({
            domain: buildDomain(chainId, relayVerifier(relay)),
            types: RESOLVE_PROCESS_TYPES,
            primaryType: "ResolveProcess",
            message: { processId, runningTotal },
        });
        const { id } = await client.submitResolve(processId, runningTotal, commitments, buyerSig);
        return { act: "resolve", operationId: id, relayUrl: url };
    }, [known, chainId, signTypedDataAsync]);

    /** One attestation as `role`: `AttestSeller` or `AttestBuyer` signed under
     *  the verifier's domain over the order's id there
     *  (`batchAttestationTypedData`), sent with its fingerprints only, as the
     *  coordinator takes them. */
    const attest = useCallback(async (role: PartyRole, at: BatchAttestation): Promise<RelayReceipt> => {
        const relay = known();
        const { url, client } = relay;
        const signature = await signTypedDataAsync(batchAttestationTypedData(role, at, chainId, relayVerifier(relay)));
        const { id } = await client.submitSignedAttestation(role, at, signature);
        return { act: "attest", operationId: id, relayUrl: url };
    }, [known, chainId, signTypedDataAsync]);

    return { relay, resolveProcess, attest };
}

/** Send a fully signed commitment, both signatures under the verifier's
 *  domain, to `relay`. The verifier pulls both bonds when a batch carries it, and the
 *  relay refuses a commitment whose bonds are not funded to the verifier.
 *  `payment` is what the operator draws the order's cost from
 *  (`priceBatchOrder`): the relay takes no commit without one. */
export async function commitThroughRelay(
    relay: KnownRelay | null,
    commitment: Commitment,
    buyerSig: `0x${string}`,
    sellerSig: `0x${string}`,
    payment: SequencerPayment,
): Promise<RelayReceipt> {
    if (!relay) throw new Error(NO_CHECKED_RELAY);
    const { id } = await relay.client.submitCommit(commitment, buyerSig, sellerSig, payment);
    return { act: "commit", operationId: id, relayUrl: relay.url, commitDeadline: commitment.commitDeadline };
}
