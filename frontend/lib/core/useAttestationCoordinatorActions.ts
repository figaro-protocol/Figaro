"use client";

import { useCallback, useState } from "react";
import { useAccount, useChainId, usePublicClient, useWaitForTransactionReceipt, useWriteContract } from "wagmi";
import type { Abi, Hex } from "viem";
import { simulateWriteVerify, type ContractCall } from "@/lib/shared/contractWrite";
import { ATTESTATION_COORDINATOR_ABI } from "@figaro-protocol/sdk";
import { getAttestationCoordinator, getBatchVerifier } from "@/lib/core/contracts";
import { extractErrorMessage } from "@/lib/shared/errors";
import { fetchAgreement } from "@/lib/core/agreementFetch";
import { getAllOrderCommitted, getStringArg } from "@/lib/core/indexer";
import { committedRowCommitment } from "@/lib/core/signedCommitment";
import { keccak256 } from "viem";
import { hexEqual } from "@/lib/shared/evm";
import { truncateHex } from "@/lib/shared/formatHex";
import {
    PROVENANCE_LEAF_KEY,
    buildSignedClauseInclusionProof,
    provenanceLeafAttestation,
    hashClauseData,
    type Agreement,
    type Commitment,
} from "@figaro-protocol/sdk";
import { forgetKeptWitnessContent, keepPrivateWitnessContent, publishWitnessContent, readKeptWitnessContent } from "@/lib/core/witnessContent";
import type { WitnessHolder } from "@/lib/shared/holderStorage";
import { getClauseSpec } from "@/lib/shared/clauseSpecSource";
import type { PartyRole } from "@/lib/core/walletProcessQueries";
import type { RelayReceipt } from "@/lib/core/useRelayActions";
import type { BatchAttestation } from "@figaro-protocol/sdk/agent";
import type { ResolutionUniverse } from "@figaro-protocol/sdk";

/**
 * The clause fingerprint and the inclusion proof an attestation of
 * `clauseId` carries, from the signed agreement the order committed: the
 * agreement format's provenance leaf under the reserved key, else the
 * committed clause whose on-chain id is `clauseId`. Returns the reason in
 * place of a receipt when the agreement holds no such leaf. Only the
 * fingerprint is returned, never the preimage: the coordinator takes the
 * hash, so a private clause's plaintext never touches calldata.
 */
export function attestationReceipt(
    agreement: Agreement,
    clauseId: Hex,
): { clauseDataHash: Hex; proof: readonly Hex[] } | { problem: string } {
    if (hexEqual(clauseId, PROVENANCE_LEAF_KEY)) {
        if (agreement.provenance === undefined) return { problem: "The signed agreement names no process design — no provenance leaf to attest" };
        return provenanceLeafAttestation(agreement);
    }
    // The clauseId here is a runtime value (the clause being attested), not a
    // hardcoded literal — find its clause by matching the on-chain id.
    const clauseEntry = agreement.clauses.find((s) => hexEqual(s.clause, clauseId));
    if (!clauseEntry) return { problem: `Clause ${truncateHex(clauseId, { head: 10, tail: 0 })} not committed in the signed agreement` };
    return { clauseDataHash: hashClauseData(clauseEntry), proof: buildSignedClauseInclusionProof(agreement, clauseEntry.clause).proof };
}

/** One direct-path attestation as it is sent from `account`: the call
 *  `submitAttestation` simulates and sends to the AttestationCoordinator, and
 *  the call whose gas cost a page reads before the send. A re-assert's
 *  `contentRef` is the committed clause's own fingerprint; other content is
 *  bound by its hash. The batch path has no such call: the attestation is a
 *  signed operation sent to a relay. */
export function attestationCall(
    coordinator: Hex,
    role: PartyRole,
    receipt: { target: Commitment; clauseId: Hex; stage: number; clauseDataHash: Hex; proof: readonly Hex[]; contentRef: Hex },
    account: Hex,
): ContractCall {
    const { target, clauseId, stage, clauseDataHash, proof, contentRef } = receipt;
    return {
        address: coordinator,
        abi: ATTESTATION_COORDINATOR_ABI as Abi,
        functionName: role === "seller" ? "attestAsSeller" : "attestAsBuyer",
        args: [target, clauseId, stage, clauseDataHash, proof, contentRef],
        account,
    };
}

/** The content reference an attestation binds: the hash of its content, or
 *  for a re-assert (no content) the committed clause's own fingerprint. */
export function attestationContentRef(content: Hex | undefined, clauseDataHash: Hex): Hex {
    return content ? keccak256(content) : clauseDataHash;
}

type AttestationInput = {
    /** The order being attested — its `checkoutHash` anchors the inclusion
     *  proof. On the buyer path the caller must equal `c.buyer` (which equals
     *  the process's rootBuyer by commit invariant). */
    orderHash: Hex;
    clauseId: Hex;
    stage: number;
    /**
     * ABI-encoded content per the clause's encoding. Omit to default to the
     * committed `clauseData` — correct when the attestation RE-ASSERTS the
     * committed clause (content == clauseData; e.g. handoff, geo, modality,
     * emissions-disclosure). Supply an explicit value when the runtime witness DIFFERS
     * from the committed clause (merchant-process / courier-process ladders,
     * proximity proof, measurement). Either way the attestation is merkle-bound
     * to the committed clause under `checkoutHash` — that binding is the check,
     * uniform across both; there is no "cross-checked" vs "runtime" clause tier.
     */
    content?: Hex;
    failureMessage?: string;
};

/** How an attestation on an order the batch verifier committed is sent: the
 *  batch path's signed form, to a relay (`useRelayActions` `attest`). Absent,
 *  an attestation on a batched order is refused before anything is kept,
 *  published or signed. */
interface AttestationTransports {
    attestOnBatchPath?: (role: PartyRole, at: BatchAttestation) => Promise<RelayReceipt>;
}

export function useAttestationCoordinatorActions({ attestOnBatchPath }: AttestationTransports = {}) {
    const { address } = useAccount();
    const publicClient = usePublicClient();
    const chainId = useChainId();
    const coordinator = getAttestationCoordinator();
    const hasCoordinator = !!coordinator;
    const { writeContractAsync, data: hash, isPending } = useWriteContract();
    const { isLoading: isConfirming, isSuccess } = useWaitForTransactionReceipt({ hash });
    const [error, setError] = useState("");

    const ensureCoordinatorAccess = useCallback(() => {
        if (!coordinator || !address) {
            const message = "Attestation coordinator unavailable for this wallet or network.";
            setError(message);
            throw new Error(message);
        }
        return { account: address, coordinator };
    }, [coordinator, address]);

    /** The order's signed commitment and the path whose contract committed
     *  it, read from its `OrderCommitted` (either emitter). */
    const loadTarget = useCallback(async (orderHash: Hex): Promise<{ target: Commitment; path: ResolutionUniverse }> => {
        // Reconstruct the target Commitment from its OrderCommitted event — the
        // indexer is the source, no commitment store. The page's chain id is
        // the domain the commitment was signed in.
        // The party's own act, which the coordinator refuses for a wrong
        // target: a disagreement with a second reading never fails this read
        // (`HistoryReadOptions`).
        const log = (await getAllOrderCommitted(chainId, { ownAct: true }))
            .find((l) => hexEqual(getStringArg(l, "orderHash"), orderHash));
        if (!log) {
            const message = `Unable to reconstruct commitment for ${truncateHex(orderHash, { head: 10, tail: 0 })}`;
            setError(message);
            throw new Error(message);
        }
        const args = (log as { args?: Record<string, unknown> }).args ?? {};
        const c: Commitment = {
            processId: String(args.processId) as Hex,
            buyer: String(args.buyer) as Hex,
            seller: String(args.seller) as Hex,
            token: String(args.token) as Hex,
            payment: BigInt((args.payment as bigint | string | number) ?? 0),
            runningTotal: BigInt((args.runningTotal as bigint | string | number) ?? 0),
            checkoutHash: String(args.checkoutHash) as Hex,
            salt: BigInt((args.salt as bigint | string | number) ?? 0),
            commitDeadline: BigInt((args.commitDeadline as bigint | string | number) ?? 0),
        };
        // The coordinator, and on the batch path the proof, recompute the
        // orderHash from hashStruct(commitment), so they need the SIGNED
        // commitment: the root's processId 0, restored under its path's
        // domain. A row whose fields do not hash to its own order hash is not
        // the commitment the chain holds, and nothing is built on it.
        const path: ResolutionUniverse = hexEqual((log as { address?: string }).address, getBatchVerifier() ?? undefined) ? "batch" : "direct";
        const target = committedRowCommitment({ ...c, orderHash }, chainId, path);
        if (!target) {
            const message = `The order ${truncateHex(orderHash, { head: 10, tail: 0 })} that this page's endpoint returned does not hash to its own order hash, so no attestation is built on it.`;
            setError(message);
            throw new Error(message);
        }
        return { target, path };
    }, [chainId]);

    const loadCommitment = useCallback(async (orderHash: Hex) => (await loadTarget(orderHash)).target, [loadTarget]);

    /**
     * Build the `clauseDataHash` + inclusion `proof` arguments for an attestation
     * against a target order's `checkoutHash`. Reads the signed agreement
     * from IPFS, at the address the connected wallet witnessed on the page's
     * chain, finds the clause for `clauseId`,
     * and produces the merkle inclusion proof the coordinator verifies. Returns
     * the clause FINGERPRINT (`keccak256` of its canonical bytes), never the
     * preimage — the coordinator takes only the hash, so a private clause's
     * plaintext never touches calldata.
     */
    const buildReceipt = useCallback(async (targetCheckoutHash: Hex, clauseId: Hex) => {
        const holder = address && publicClient?.chain ? { address, chainId: publicClient.chain.id } : null;
        const read = await fetchAgreement(targetCheckoutHash, null, { holder });
        if (read.status !== "present") {
            const message = `Agreement unavailable for ${truncateHex(targetCheckoutHash, { head: 10, tail: 0 })} — `
                + `cannot generate inclusion proof`;
            setError(message);
            throw new Error(message);
        }
        const receipt = attestationReceipt(read.value, clauseId);
        if ("problem" in receipt) {
            setError(receipt.problem);
            throw new Error(receipt.problem);
        }
        return receipt;
    }, [address, publicClient]);

    /** File one attestation as either party of the order — the coordinator
     *  entry point (`attestAsSeller` / `attestAsBuyer`) is the only
     *  role-dependent part; both take the attested order's commitment. An
     *  order the batch verifier committed is attested on the batch path: the
     *  same commitment, clause hash, proof and content reference, signed
     *  under the verifier's domain and sent to a relay (`attestOnBatchPath`);
     *  its answer is the relay's receipt, not a transaction hash. */
    const submitAttestation = useCallback(async (role: PartyRole, {
        orderHash,
        clauseId,
        stage,
        content,
        failureMessage = "Transaction failed",
    }: AttestationInput): Promise<Hex | RelayReceipt> => {
        if (!address) {
            const message = "Attestation coordinator unavailable for this wallet or network.";
            setError(message);
            throw new Error(message);
        }
        const account = address;
        setError("");
        // The place of a copy this filing kept, until a transaction hash
        // exists. A failure while it is set means the content was never
        // referenced on the chain, so the copy is removed; once the wallet
        // returns a hash the copy stays, whether the transaction lands,
        // reverts or its outcome is unknown.
        let keptUnsent: { orderHash: Hex; clauseId: Hex; stage: number; contentRef: Hex } | null = null;
        // The copy is kept for the attesting wallet on the chain the order
        // is read from (`loadCommitment` refuses where there is none).
        let holder: WitnessHolder | null = null;
        try {
            const { target, path } = await loadTarget(orderHash);
            // Each path's sender is known before anything is kept or sent.
            const sendBatched = path === "batch" ? attestOnBatchPath : undefined;
            if (path === "batch" && !sendBatched) {
                throw new Error("This order is on the batch path, and no relay that passes the check is known, so nothing was signed or sent.");
            }
            const attestationCoordinator = path === "direct" ? ensureCoordinatorAccess().coordinator : null;
            holder = publicClient?.chain ? { address: account, chainId: publicClient.chain.id } : null;
            const { clauseDataHash, proof } = await buildReceipt(target.checkoutHash as Hex, clauseId);
            // Re-assert (content omitted) ⇒ contentRef IS the committed clause's
            // fingerprint; otherwise bind the runtime content by its hash. The
            // content preimage lives off-chain, never in calldata.
            const contentRef = attestationContentRef(content, clauseDataHash);

            // The attester keeps its own private content, the bytes with
            // the blinding value inside them, BEFORE anything is sent: a
            // private set is never pinned, so this copy is the only one, and
            // a crash between sending and keeping would lose it. Every
            // filing passes here (the capability executors and the
            // ceremony panels), so this is the one keep. A browser that
            // refuses the write sends nothing. A re-assert's content is the
            // committed clause, already held with the agreement.
            // A copy this browser held before the filing began is never
            // removed by it.
            const place = { orderHash, clauseId, stage, contentRef };
            const heldBefore = content !== undefined && readKeptWitnessContent(holder, place) !== null;
            const kept = content ? keepPrivateWitnessContent(holder, { orderHash, clauseId, stage, content }) : "public";
            if (kept === "refused") {
                const title = getClauseSpec(clauseId)?.title ?? "clause";
                throw new Error(`This browser could not keep the private content of this ${title} attestation, so it was not sent: without that copy no one could open the attestation later.`);
            }
            if (kept === "kept" && !heldBefore) keptUnsent = place;

            // Public-disposition content publishes at its fingerprint-derived
            // keccak-CID so any audit reader can resolve the values; private or
            // unknown-spec content is withheld inside (fail-closed). Published
            // BEFORE the broadcast: the chain event is what readers key on, so
            // the preimage must be resolvable the moment the event exists — a
            // post-broadcast pin races the caller's next navigation and dies
            // mid-flight. Best-effort: a pin failure never blocks the
            // attestation (an unattested orphan pin is public content, erasable).
            // Re-asserts publish nothing: their preimage is the committed
            // clause, already in the agreement pin.
            if (content) await publishWitnessContent({ clauseId, stage, content });

            if (sendBatched) {
                const receipt = await sendBatched(role, { target, clauseId, stage, contentRef, clauseDataHash, proof: [...proof] });
                // The relay holds the signed operation, which can land: the
                // copy stays, as it does once a transaction hash exists.
                keptUnsent = null;
                return receipt;
            }

            // `loadTarget` resolved, so the public client is present.
            return await simulateWriteVerify({
                client: publicClient!,
                writeContractAsync: async (config) => {
                    const txHash = await writeContractAsync(config);
                    keptUnsent = null;
                    return txHash;
                },
                ...attestationCall(attestationCoordinator!, role, { target, clauseId, stage, clauseDataHash, proof, contentRef }, account),
                failureMessage,
            });
        } catch (cause: unknown) {
            if (keptUnsent) forgetKeptWitnessContent(holder, keptUnsent);
            const message = extractErrorMessage(cause, failureMessage);
            setError(message);
            throw new Error(message);
        }
    }, [address, ensureCoordinatorAccess, loadTarget, attestOnBatchPath, buildReceipt, writeContractAsync, publicClient]);

    return {
        submitAttestation,
        // Composable building blocks — a custom attestation surface can
        // reconstruct the commitment and build the inclusion receipt without
        // re-implementing either step.
        loadCommitment,
        buildReceipt,
        isPending,
        isConfirming,
        isSuccess,
        error,
        isAvailable: hasCoordinator && !!address,
    };
}