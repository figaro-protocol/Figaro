/**
 * lib/designer/publishProcessDesign.ts — AUTHORING: pin + anchor a process design.
 *
 * Designer-tier only. Builds the off-chain process design from a design
 * snapshot, registers each newly agreement on the list of keys under the agreement kind,
 * pins the process design to IPFS, and registers it on the list of keys under the process design kind.
 * READING published process designs (the `ProcessDesignChoice` enrichment) lives in
 * `@/lib/registries/processDesignChoices` — design is design; reading is everyone's.
 *
 * Publish flow:
 *   1. Build the process design from the snapshot — one agreement per canvas
 *      order, each binding a registered agreement by key (one the designer
 *      bound, or one newly composed from the order's clauses), the topology
 *      parents in the entry's own `follows` — plus prose.
 *   2. Compute the process design hash (the merkle root over the agreements
 *      and the process design clauses — the process design's identity).
 *   3. Pin the process design to IPFS and simulate
 *      the list of keys' register(processDesignHash, contentURI); pin
 *      each newly agreement no registry binds yet and simulate its
 *      the list of keys' register(key, uri). Every check passes
 *      before any write is sent.
 *   4. Send each agreement registration with its stake — one transaction,
 *      one receipt each — then the list of keys' `register`.
 *      Before the call, a CLIENT-SIDE publish guard checks
 *      that the agreement count fits the per-process gas
 *      ceiling, derived at runtime from the active chain's block gas limit
 *      via `maxOrdersResolvablePerProcess` in `@/lib/shared/chainGasCeilings`.
 *      The count is not a contract parameter and is never stored on-chain.
 *
 * No graceful retry, no optimistic UI — the publish is a single atomic
 * step from the user's POV: success means the composition is permanently
 * bound to (msg.sender, ipfs URI).
 */

import { useAccount, useWriteContract, usePublicClient } from "wagmi";
import type { Abi } from "viem";
import { KEY_REGISTRY_NAME, readRegistrationDeposit, type RegistrationDepositReader } from "@/lib/registries/registrationDeposit";
import { requirePresent, simulateWrite, simulateWriteVerify } from "@/lib/shared/contractWrite";
import { useTrackedWrite } from "@/lib/shared/useTrackedWrite";
import { DEFAULT_IPFS_SERVICE } from "@/lib/shared/ipfsService";
import type { DesignSnapshot } from "@/lib/designer/syntheticDesignStore";
import { assertPublicClauseValues, canonicalize, composeOrderAgreement, serializeProcessDesign, type RegisteredAgreement, type SpecSource } from "@figaro-protocol/sdk";
import { snapshotToProcessDesign } from "@/lib/designer/draftToProcessDesign";
import { specSource } from "@/lib/shared/clauseSpecSource";
import { deriveProcessDesignSlug } from "@/lib/shared/processDesign";
import { hexEqual } from "@/lib/shared/evm";
import { maxOrdersResolvablePerProcess } from "@/lib/shared/chainGasCeilings";
import { AGREEMENT_KIND, KEY_REGISTRY_ABI, PROCESS_DESIGN_KIND, getKeyRegistry } from "@/lib/registries/contracts";
import {
    readAgreementBinding,
    agreementRegisterRevertMessage,
} from "@/lib/registries/useAgreementRegistry";
import {
    processDesignRegisterRevertMessage,
    type PublishOutcome,
} from "@/lib/registries/useProcessDesignRegistry";

const KEY_REGISTRY_UNSET = "The list of keys' address is not configured (NEXT_PUBLIC_KEY_REGISTRY).";

/** The client a registration needs: the stake read, the simulation and the receipt. */
type RegistrationClient = Parameters<typeof simulateWriteVerify>[0]["client"] & RegistrationDepositReader;

export interface RegisteredAgreementOutcome {
    agreementHash: `0x${string}`;
    /** The registration's transaction and pinned document, or null when the
     *  registry already bound the key (first write wins; nothing was sent). */
    hash: `0x${string}` | null;
    ipfsURI: string | null;
}

/**
 * Pin ONE agreement and register it on the list of keys under the agreement kind under its
 * key with the registry's stake. The pin is public, so a document that carries a
 * value of a private field is refused before it (`assertPublicClauseValues`) — the one registration path, whether a
 * designer registers an agreement on its own from the drawer or a process design's
 * publish registers each agreement's new agreement. A key the registry
 * already binds is skipped and reported as such: the same clauses always key
 * to one registration. Every check (the pin, the simulation) passes before
 * the wallet opens; the write waits for a `success` receipt.
 */
export async function registerAgreement(args: {
    client: RegistrationClient;
    writeContractAsync: Parameters<typeof simulateWriteVerify>[0]["writeContractAsync"];
    address: `0x${string}`;
    doc: RegisteredAgreement;
    agreementHash: `0x${string}`;
    ipfs?: Pick<typeof DEFAULT_IPFS_SERVICE, "publishJSON">;
    readBinding?: typeof readAgreementBinding;
    specs?: SpecSource;
}): Promise<RegisteredAgreementOutcome> {
    const { client, writeContractAsync, address, doc, agreementHash } = args;
    // The document is pinned in public: no value of a private field, and no
    // value of a clause whose spec cannot be read, goes into it.
    assertPublicClauseValues(doc.clauses, args.specs ?? specSource(), "the agreement");
    const ipfs = args.ipfs ?? DEFAULT_IPFS_SERVICE;
    const readBinding = args.readBinding ?? readAgreementBinding;
    const agreementRegistry = requirePresent(getKeyRegistry(), KEY_REGISTRY_UNSET);
    if (await readBinding(agreementHash, client as never)) {
        return { agreementHash, hash: null, ipfsURI: null };
    }
    const agreementDeposit = await readRegistrationDeposit(client, agreementRegistry, KEY_REGISTRY_ABI as Abi, KEY_REGISTRY_NAME);
    // The pinned document carries the designer's words beside the clauses;
    // the key is over the clauses alone.
    const pinned = await ipfs.publishJSON(JSON.parse(canonicalize(doc)));
    const hash = await simulateWriteVerify({
        client,
        writeContractAsync,
        address: agreementRegistry,
        abi: KEY_REGISTRY_ABI as Abi,
        functionName: "register",
        args: [AGREEMENT_KIND, agreementHash, pinned.uri],
        value: agreementDeposit,
        account: address,
        revertMessage: agreementRegisterRevertMessage(agreementHash),
        failureMessage: "The agreement registration was not created.",
    });
    return { agreementHash, hash, ipfsURI: pinned.uri };
}

/**
 * Register ONE order's agreement on its own, from the drawer: the
 * clauses the designer selected for the order compose through the SDK's one
 * composition rule (`composeOrderAgreement` — value-free but for design
 * fills, the scope check, at least one clause), then
 * `register`.
 * The registered key is what the agreement then binds, and what any other
 * process design's drawer offers from the live registry.
 */
export function useRegisterDesignedAgreement() {
    const publicClient = usePublicClient();
    const { address: connected } = useAccount();
    const { writeContractAsync, isPending } = useWriteContract();

    async function registerDesignedAgreement(args: {
        clauses: Readonly<Record<`0x${string}`, Record<string, unknown>>>;
        name?: string;
    }): Promise<RegisteredAgreementOutcome> {
        const client = requirePresent(publicClient, "No public client available to read the registration stake.");
        const address = requirePresent(connected, "Connect a wallet before registering an agreement.");
        if (Object.keys(args.clauses).length === 0) {
            throw new Error("Compose at least one clause on this order before registering its agreement.");
        }
        const { composed, agreementHash } = composeOrderAgreement({ clauses: args.clauses, specs: specSource() });
        const doc: RegisteredAgreement = { ...(args.name ? { name: args.name } : {}), ...composed };
        return registerAgreement({ client: client as never, writeContractAsync, address, doc, agreementHash });
    }

    return { registerDesignedAgreement, isPending };
}

export function usePublishProcessDesign() {
    const publicClient = usePublicClient();
    const { address: connected } = useAccount();
    const { writeContractAsync, status } = useTrackedWrite();

    /** Build the process design from the snapshot, register each newly composed
     *  agreement, pin the process design to IPFS, fetch the registry's stake amount,
     *  simulate to catch reverts (composition already anchored, wrong stake)
     *  BEFORE opening the wallet, send the transaction, then wait for the
     *  receipt and verify status is `success`. Returns the transaction hash +
     *  IPFS URI on confirmed success, beside one entry per agreement
     *  registered. Throws on any failure — no wallet, IPFS down,
     *  insufficient ETH, composition collision, on-chain revert, etc.
     *
     *  `reviewedProcessDesignHash` is the BYTE-EQUALITY GATE: the identity the
     *  caller last showed a human. The anchor is permanent, so the bytes that
     *  go out must be the bytes that were seen — if the build no longer hashes
     *  to what was reviewed, this refuses before anything is pinned or signed
     *  rather than anchoring a composition nobody read. */
    async function publish(
        snapshot: DesignSnapshot,
        reviewedProcessDesignHash?: `0x${string}`,
    ): Promise<PublishOutcome> {
        const registry = requirePresent(getKeyRegistry(), KEY_REGISTRY_UNSET);
        const client = requirePresent(publicClient, "No public client available to read the registration stake.");
        const address = requirePresent(connected, "Connect a wallet before publishing.");
        // Hard cap = the resolve ceiling: every order must resolve in one atomic
        // resolveProcess within a block. Same ceiling the designer canvas gates
        // node addition on, so a process design designed there never trips this — the
        // guard catches forked / hand-crafted process designs. (Commit landing rate is
        // a checkout-time signal, not a size cap; see chainGasCeilings.)
        const perProcessCap = await maxOrdersResolvablePerProcess(client);
        if (snapshot.orders.length > perProcessCap) {
            throw new Error(
                `Process design has ${snapshot.orders.length} orders; ${perProcessCap} is the most the SDK plans to fit in one atomic resolveProcess on this chain (its own estimate from the block's gas limit, not a limit the chain enforces). Compose multiple processes instead.`,
            );
        }
        const deposit = await readRegistrationDeposit(client, registry, KEY_REGISTRY_ABI as Abi, KEY_REGISTRY_NAME);
        // Publish the no-hash process design: per order, who's bound, its
        // topology parents, and the selected clauses. The fingerprint forms later
        // at checkout when the parties fill the clause fields.
        // The ONE draft→process design walk (`draftToProcessDesign`), shared with
        // the hand-off panel and the canvas identity readout. It VERIFIES scope
        // placement: a process-design-scoped clause on an order,
        // or an agreement-scoped one at process design level, throws here — publish
        // refuses, never a silent no-op.
        const built = snapshotToProcessDesign(snapshot);
        const { processDesign } = built;
        const { json, processDesignHash } = serializeProcessDesign(processDesign);
        // One process design, one hash: refuse before the pin and before the wallet
        // when this build is not the composition the caller reviewed.
        if (reviewedProcessDesignHash && !hexEqual(processDesignHash, reviewedProcessDesignHash)) {
            throw new Error(
                `This draft now builds a different composition than the one reviewed `
                + `(reviewed ${reviewedProcessDesignHash}, builds ${processDesignHash}). `
                + `Nothing was published — reopen it in the editor and review again.`,
            );
        }
        // The slug is presentation, derived from the process design hash —
        // identical compositions collapse to one on-chain binding (the
        // registry's first-write-wins dedups them); the user never names it.
        const slug = deriveProcessDesignSlug(processDesignHash);

        // EVERY CHECK BEFORE ANY WRITE. The pins are content addressing, not
        // chain writes; the simulations surface a typed revert before the
        // wallet opens. Only once the process design's registration and every new
        // agreement's registration simulate clean is anything sent — so a
        // publish that would revert (a composition already anchored, a stake
        // mismatch) leaves no agreement registered and no stake placed.
        // The process design and each new agreement are pinned in public:
        // refuse, before any pin, a value of a private field or of a clause
        // whose spec cannot be read, however it reached the build.
        const specs = specSource();
        assertPublicClauseValues(processDesign.processDesignClauses ?? {}, specs, "the process design");
        for (const entry of processDesign.agreements) assertPublicClauseValues(entry.clauses, specs, "the process design");
        for (const doc of Object.values(built.agreements)) assertPublicClauseValues(doc.clauses, specs, "the agreement");
        const ipfs = await DEFAULT_IPFS_SERVICE.publishJSON(JSON.parse(json));
        const processDesignCall = {
            address: registry,
            abi: KEY_REGISTRY_ABI as Abi,
            functionName: "register",
            args: [PROCESS_DESIGN_KIND, processDesignHash, ipfs.uri],
            value: deposit,
            account: address,
            revertMessage: processDesignRegisterRevertMessage(slug),
        };
        await simulateWrite(client, processDesignCall);

        // The agreements newly composed for this process design: each one no
        // registry binds yet is pinned and simulated now, and registered
        // FIRST below (one stake each), so every agreement the process design names
        // is readable the moment the process design anchors. A key the registry
        // already binds is skipped — the same clauses always key to one
        // registration.
        const toRegister: { agreementHash: `0x${string}`; uri: string; call: Parameters<typeof simulateWrite>[1] }[] = [];
        const newKeys = Object.keys(built.agreements) as `0x${string}`[];
        if (newKeys.length > 0) {
            const agreementRegistry = requirePresent(getKeyRegistry(), KEY_REGISTRY_UNSET);
            const agreementDeposit = await readRegistrationDeposit(client, agreementRegistry, KEY_REGISTRY_ABI as Abi, KEY_REGISTRY_NAME);
            for (const agreementHash of newKeys) {
                if (await readAgreementBinding(agreementHash, client)) continue;
                const index = processDesign.agreements.findIndex((s) => hexEqual(s.agreementHash, agreementHash));
                // The pinned document carries the designer's words beside the
                // clauses; the key is over the clauses alone.
                const doc: RegisteredAgreement = {
                    ...(processDesign.name ? { name: `${processDesign.name} · order ${index + 1}` } : {}),
                    clauses: built.agreements[agreementHash].clauses,
                };
                const pinned = await DEFAULT_IPFS_SERVICE.publishJSON(JSON.parse(canonicalize(doc)));
                const call = {
                    address: agreementRegistry,
                    abi: KEY_REGISTRY_ABI as Abi,
                    functionName: "register",
                    args: [AGREEMENT_KIND, agreementHash, pinned.uri],
                    value: agreementDeposit,
                    account: address,
                    revertMessage: agreementRegisterRevertMessage(agreementHash),
                };
                await simulateWrite(client, call);
                toRegister.push({ agreementHash, uri: pinned.uri, call });
            }
        }

        // The writes: agreements first, then the process design. Each waits for a
        // `success` receipt (`simulateWriteVerify`), so the UI never declares
        // success on a transaction the chain rejected.
        const agreements: PublishOutcome["agreements"] = [];
        for (const { agreementHash, uri, call } of toRegister) {
            const agreementTx = await simulateWriteVerify({
                ...call,
                client,
                writeContractAsync,
                failureMessage: "The agreement registration was not created.",
            });
            agreements.push({ agreementHash, hash: agreementTx, ipfsURI: uri });
        }

        const txHash = await simulateWriteVerify({
            ...processDesignCall,
            client,
            writeContractAsync,
            failureMessage: "The composition binding was not created.",
        });

        return { hash: txHash, ipfsURI: ipfs.uri, slug, agreements };
    }

    return { publish, ...status };
}
