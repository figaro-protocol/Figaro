"use client";

/**
 * CheckoutView — the buyer's order surface at `/s/checkout?seller=<address>`.
 *
 * Driven EXCLUSIVELY by the seller's bound process design. The checkout names no
 * clause and knows no modality: it reads the process design from the seller's
 * profile, walks the process design's own topology + clauses, computes the bond,
 * validates the off-chain spec, runs the bilateral / multi-order commit, and redirects to
 * `/orders/view?process=<processId>`. Every order's clauses come straight from the
 * process design; every sub-order's seller is resolved generically from the process design's
 * `coSellerBindings`. No courier picker, no modality taxonomy, no
 * buyer-set pricing — those are the process design's concerns, not the checkout's.
 *
 * The cart is read-only here: it is the buyer's line-item selection, edited on
 * the browse page. Checkout reads it, it does not mutate it.
 */

import { stillToFill } from "@/components/shared/stillToFill";
import Link from "@/components/shared/Link";
import { PublishTargetNotice } from "@/components/shared/PublishTargetNotice";
import { useEffect, useMemo, useRef, useState } from "react";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";
import { useNetworkRead } from "@/lib/shared/useNetworkRead";
import { useChainId, usePublicClient } from "wagmi";
import { DEVNET_CHAIN_ID } from "@/lib/shared/chains";
import { deploymentFingerprint } from "@/lib/shared/deploymentFingerprint";
import { useConnectInjected } from "@/hooks/useConnectInjected";
import { Button } from "@/components/ui/Button";
import { Select } from "@/components/ui/Select";
import { Input } from "@/components/ui/Input";
import { CartLineList } from "@/components/runtime/CartLineList";
import { CheckoutSigningNote } from "@/components/runtime/CheckoutSigningNote";
import { TokenContractPanel } from "@/components/runtime/TokenContractPanel";
import { GasCostLine } from "@/components/runtime/GasCostLine";
import { PaymentQuoteLine } from "@/app/(app)/s/checkout/_components/PaymentQuoteLine";
import { useCommerce, useCheckout } from "@/lib/checkout";
import { useCartStore } from "@/lib/checkout/cartStore";
import { useRegisteredCatalogs } from "@/lib/registries/useRegisteredCatalogs";
import {
    processDesignHashOf,
    planSubOrderSellers,
    rootAgreementOf,
    readUtilityTokenPin,
    agreementClauses,
    acceptedPaths,
    isDecimalAmountString,
    listedPriceInSmallestUnit,
    type ResolutionUniverse,
    maxOrdersResolvablePerProcess,
} from "@figaro-protocol/sdk";
import { CONTRACTS, getBatchVerifier } from "@/lib/core/contracts";
import { namedPathContract } from "@/lib/core/signedCommitment";
import { useCheckedRelay } from "@/lib/registries/useCheckedRelay";
import { batchShared, offeredPaths, plannedSellers, useBatchPayable } from "@/lib/checkout/pathChoice";
import { RelayPanel } from "@/components/runtime/RelayPanel";
import { PENDING, mapRead, present, unreadOf, type NetworkRead, presentValue } from "@/lib/shared/networkRead";
import { PageUnread } from "@/components/shared/PageUnread";
import { ProcessDesignRefusedNotice } from "@/components/shared/ProcessDesignRefusedNotice";
import { getProcessDesignRefusal } from "@/lib/registries/useAgreementRegistry";
import { MemberNotFound } from "@/app/(app)/s/_components/MemberNotFound";
import { checkoutMeasureRefusals, executeProcessDesignCheckout, type ProcessDesignCheckoutParams } from "@/lib/checkout/processDesignCheckout";
import {
    deriveAgreementGroups,
    buyerBondLegs,
    deriveKitBreakdown,
    unfilledRequiredFills,
    mergeProcessDesignClauseFills,
    unpriceablePriceRefusal,
} from "@/lib/checkout/checkoutDerivations";
import { AGENT_DELIVERY_SIGNATURE_LINE, agentDeliveryFailureLine, postToAgentEndpoint, useDispatchRace } from "@/lib/checkout/dispatchRace";
import { readCheckedMemberProfile } from "@/lib/data/handoff/sealedOrders";
import { useHandoffMessageSigner } from "@/lib/data/handoff/useCeremonyChannel";
import { DispatchRacePanel, type RaceStartPolicy } from "@/components/runtime/DispatchRacePanel";
import { CommitmentSharePanel } from "@/components/runtime/CommitmentSharePanel";
import { SellerCatalogPicker, type SellerSelection } from "@/components/runtime/SellerCatalogPicker";
import { OneWalletBothSidesNote } from "@/components/runtime/OneWalletBothSidesNote";
import { useHeldValues } from "@/lib/composability/heldValues";
import type { BuyerFundingRequest, NotSentReason } from "@/lib/checkout/orderCommitmentFlow";
import {
    translateListedPrice,
    type ListedPriceTranslation,
} from "@/lib/composability/swapFunding";
import { SELLER_KEY_LACK } from "@/lib/shared/sealingKeyHoldLine";
import { SwapFundingPanel } from "./SwapFundingPanel";
import { assertDeadlineStands } from "@/lib/checkout/commitDeadline";
import { FundingAuthorizeFailedLine, bondShortfall, fundingActLabel, fundingRequestOf, fundingSymbolOf, marginHolds, shortOfBond, fundingPanelProps } from "./swapFundingAct";
import { StepIndicator } from "@/components/shared/StepIndicator";
import { buyerCheckoutStrip } from "@/lib/checkout/checkoutSteps";
import { useSwapFunding, fundingBlocksTheAct } from "@/lib/composability/useSwapFunding";
import { useFundingMargin } from "@/lib/composability/useFundingMargin";
import useTokenDecimals from "@/lib/core/useTokenDecimals";
import { useApproveThenAct } from "@/hooks/useApproveThenAct";
import { FieldControl } from "@/components/runtime/FieldControl";
import { isSiblingFormatSource, type FormatPreset } from "@/components/runtime/fieldFormatInputs";
import { useSymbolOrDeclared } from "@/hooks/useSymbolOrDeclared";
import { calculateBonds, CHECKOUT_QUANTITY_SOURCE } from "@figaro-protocol/sdk";
import { extractErrorMessage } from "@/lib/shared/errors";
import { hexEqual, normalizeAddressParam } from "@/lib/shared/evm";
import { truncateHex } from "@/lib/shared/formatHex";
import { parseSendableToken, typedAmountRefusal } from "@/lib/shared/typedAmount";
import { tokenFigure, tokenFigureWithSymbol } from "@/lib/shared/utils";
import { useMemberBoundProcessDesigns, withBoundCoSellers } from "@/lib/registries/useMemberBoundProcessDesigns";
import { displayNameForAddress, findListingByAddress, sellerPageHref } from "@/lib/registries/memberListing";
import { formatMass, formatVolume } from "@/lib/registries/unitConversion";
import { getClauseSpec, specSource } from "@/lib/shared/clauseSpecSource";
import { freshBlindingStore, seedsForSignedInputs, signedInputsOf, withCheckoutBlinding, type CheckoutFills } from "@/lib/checkout/checkoutBlinding";
import { useClauseSpecs } from "@/lib/registries/useClauseSpecs";
import { CredentialVerifyButton } from "@/components/runtime/CredentialVerifyButton";
import { resolveInputFormat } from "@figaro-protocol/sdk/clauses";
import { sleep } from "@figaro-protocol/sdk";
import { ChoiceRow } from "@/components/ui/ChoiceRow";
import { linesOfSeller } from "@/lib/checkout/cartLines";
import { BODY_LINK } from "@/components/shared/proseLink";

interface Props {
    sellerAddress: string;
}

/** One price the plan lists — a cart line, a bound sub-order's catalog item,
 *  the buyer's pick for an unbound sub-order — in the token its seller lists
 *  in (`listedToken`, that seller's default; undefined when the seller
 *  declares none). */
interface ListedPrice {
    key: string;
    label: string;
    seller: `0x${string}`;
    listedToken: `0x${string}` | undefined;
    listedPrice: string;
    quantity: number;
}

/** A clause of the process design that declares a composition with composition
 *  fields: an interface this frontend does not perform. Its title and the
 *  interface it names, for the one line the page shows. */
interface UnperformedComposition {
    clauseKey: string;
    title: string;
    interface: string;
}

/** Why a signed sub-order was not sent, and what the buyer does next, as the
 *  checkout says it (`NotSentReason`). */
const NOT_SENT_LINES: Record<NotSentReason, { testId: string; why: string; next: string }> = {
    "no-push-channel": {
        testId: "checkout-sub-orders-not-sent",
        why: "no push channel is open for this wallet.",
        next: "copy each one there and hand it to its seller.",
    },
    "no-sealing-key": {
        testId: "checkout-sub-orders-no-sealing-key",
        why: `${SELLER_KEY_LACK["no-key"]}; an order goes only sealed.`,
        next: "send each one from there once its seller has published one.",
    },
    "unbound-sealing-key": {
        testId: "checkout-sub-orders-unbound-key",
        why: `${SELLER_KEY_LACK["unbound-key"]}; an order goes only sealed.`,
        next: "send each one from there once its seller has published it again.",
    },
    "key-read-failed": {
        testId: "checkout-sub-orders-key-read-failed",
        why: "its seller's member profile could not be read, so it is not known whether it publishes a sealing key.",
        next: "send each one from there once the profile reads.",
    },
};

const NO_SHARED_PATH = "The sellers of this process design share no path this page can serve, so no order can be placed.";

/** The hash of a process design choice's design. */
function designHashOf(choice: { hydratedProcessDesign: { processDesign: Parameters<typeof processDesignHashOf>[0] } }) {
    return processDesignHashOf(choice.hydratedProcessDesign.processDesign);
}

export function CheckoutView({ sellerAddress }: Props) {
    const { lower: sellerAddressLower, typed: sellerAddressTyped } = normalizeAddressParam(sellerAddress);

    const chainId = useChainId();
    const publicClient = usePublicClient();
    const handoffSigner = useHandoffMessageSigner();
    // A tamper-check for the buyer: the sha256 of the on-chain address set this
    // build was made with, recomputable from the canonical deployment record.
    // Shown off the local development chain only, whose per-run addresses have
    // no canonical deployment record to check against.
    const deploymentFp = useMemo(() => deploymentFingerprint(), []);
    // Checkout's lists of members and of process designs decide what the
    // buyer signs, and nothing commits without the seller's counter-signature,
    // which its own gate gives only for a design its profile binds: a wrong
    // row costs the buyer an order nobody counter-signs, so a disagreement
    // with a second reading never fails these lists (`HistoryReadOptions`).
    const { read: catalogsRead } = useRegisteredCatalogs({ ownAct: true });
    // The discovered catalogs, read only once present: the page renders
    // nothing below until then (see the early returns).
    const sellerCatalogs = useMemo(
        () => presentValue(catalogsRead) ?? [],
        [catalogsRead],
    );

    const memberCatalog = useMemo(
        () => findListingByAddress(sellerCatalogs, sellerAddressLower) ?? null,
        [sellerCatalogs, sellerAddressLower],
    );

    const { address: buyer } = useCommerce();
    const { items } = useCartStore();
    const connectInjected = useConnectInjected();

    const boundRead = useMemberBoundProcessDesigns(sellerAddressTyped, { ownAct: true });
    const sellerBoundProcessDesigns = useMemo(
        () => presentValue(boundRead) ?? [],
        [boundRead],
    );
    // Every seller in a process must have bound the order's process design: a
    // co-seller the lead seller designates is used only when its own
    // profile binds the process design too — otherwise its sub-order falls to the
    // buyer's checkout choice, never to a seller that would refuse it.
    const boundProcessDesigns = useMemo(
        () => sellerBoundProcessDesigns.map((a) => withBoundCoSellers(a, sellerCatalogs)),
        [sellerBoundProcessDesigns, sellerCatalogs],
    );

    // The process designs the seller's profile binds that the SDK refuses for
    // what they hold (`getProcessDesignRefusal`): each is left out of the
    // choice set, as final, and the page says which and why. Read once the
    // bound designs have answered, which is when a refusal is known.
    const refusedDesigns = boundRead.status !== "present" ? [] : (memberCatalog?.processDesignBindings ?? []).flatMap((binding) => {
        const reason = getProcessDesignRefusal(binding.processDesignHash);
        return reason ? [{ processDesignHash: binding.processDesignHash, reason }] : [];
    });

    // The buyer's options ARE the seller's bound process designs — each is one
    // option, labeled by the process design's own name and keyed by its slug.
    // Fill-mechanism variants (a catalog-bound co-seller, a buyer pick)
    // are DISTINCT process designs, so picking the process design picks the mechanism;
    // the checkout hardcodes no taxonomy and reads no coordination field —
    // the mechanism is derived from binding state.
    const processDesignOptions: { slug: string; name: string }[] = useMemo(
        () => boundProcessDesigns.map((a) => ({ slug: a.slug, name: a.name })),
        [boundProcessDesigns],
    );
    // The buyer's chosen process design slug, when the seller offers more than one.
    const [selectedSlug, setSelectedSlug] = useState<string | undefined>(undefined);

    // The process design the buyer is ordering from attaches to the member PROFILE. One
    // bound process design -> use it; several -> the buyer's selected slug disambiguates which.
    // Every order commits against a published process design — there is no fallback.
    const pickedProcessDesign = boundProcessDesigns.length === 1
        ? boundProcessDesigns[0]
        : boundProcessDesigns.find((a) => a.slug === selectedSlug);

    // The buyer's checkout-time co-seller choice for a sub-order the
    // adopting seller's catalog leaves unbound (the buyer assigns it).
    const [sellerSelection, setSellerSelection] = useState<SellerSelection | null>(null);

    // The dispatch race — the OTHER way to fill the same unbound sub-order:
    // candidates countersign unsigned drafts, cheapest valid reply wins, the
    // winner's countersignature rides the commit walk. `race.result` holds
    // the winner + the reproduction inputs (salts, deadline).
    const race = useDispatchRace();
    const raceOutcome = race.result;

    // The path the order runs on, the buyer's pick among the paths every
    // named seller accepts in its binding: the lead seller, each designated
    // co-seller and the co-seller the buyer picked (`offeredPaths`). Each is
    // a read: the lead's from its bound process design, each co-seller's from its
    // discovered profile. The batch path is offered only while a relay is in
    // use whose report matches the chain, read from the buyer's own setting
    // and the named sellers' profiles, and whose operator the buyer's wallet
    // can pay. The direct path needs neither and is the pick until the buyer
    // changes it.
    const [pathPick, setPathPick] = useState<ResolutionUniverse>("direct");
    const namedCoSellers = useMemo(
        () => [
            ...(pickedProcessDesign?.coSellerBindings ?? []).flatMap((cb) => cb.addresses),
            ...(sellerSelection ? [sellerSelection.seller] : []),
        ] as `0x${string}`[],
        [pickedProcessDesign, sellerSelection],
    );
    const sellersPaths = useMemo((): NetworkRead<ResolutionUniverse[]>[] => {
        if (!pickedProcessDesign) return [];
        const lead = present<ResolutionUniverse[]>(pickedProcessDesign.paths ?? ["direct"]);
        if (namedCoSellers.length === 0) return [lead];
        if (catalogsRead.status !== "present") return [lead, catalogsRead];
        const processDesignHash = designHashOf(pickedProcessDesign);
        return [
            lead,
            ...namedCoSellers.map((a): NetworkRead<ResolutionUniverse[]> => {
                const member = findListingByAddress(sellerCatalogs, a);
                // A co-seller whose binding is not read yet is pending: never
                // an empty list, never a path.
                return member ? present(acceptedPaths(member, processDesignHash)) : PENDING;
            }),
        ];
    }, [pickedProcessDesign, namedCoSellers, catalogsRead.status, sellerCatalogs]);
    const verifierNamed = !!getBatchVerifier();
    const relayParties = useMemo(
        () => [sellerAddressTyped, ...namedCoSellers].filter((a): a is `0x${string}` => !!a),
        [sellerAddressTyped, namedCoSellers],
    );
    const batchPossible = verifierNamed && batchShared(sellersPaths);
    const checkoutRelays = useCheckedRelay(relayParties, batchPossible);
    const checkoutRelay = checkoutRelays.relay;
    const batchPayable = useBatchPayable(
        checkoutRelay,
        buyer as `0x${string}` | undefined,
        plannedSellers(
            sellerAddressTyped ?? null,
            pickedProcessDesign,
            [sellerSelection?.seller, raceOutcome?.selection.seller].filter((a): a is `0x${string}` => !!a),
        ),
    );
    const pathsOffered = offeredPaths(sellersPaths, {
        verifier: verifierNamed,
        payable: batchPayable,
        relayInUse: mapRead(checkoutRelays.read, (r) => r.relay !== null),
    });
    const orderPath: ResolutionUniverse | null = pathsOffered.status !== "present"
        ? null
        : pathsOffered.value.includes(pathPick) ? pathPick : pathsOffered.value[0] ?? null;

    // The process denomination. Resolution order: the process design's UTILITY-TOKEN
    // PIN (the designer's design.fills tailoring on the root agreement — the
    // one token the whole process design runs in, part of its identity), else the
    // BUYER'S PICK from the seller's accepted array (the social layer — the
    // seller is PAID in the picked token and spends it onward; the pick is
    // what the commitment carries), else the seller's declared default (the
    // unit of account the catalog quotes in). None ⇒ undefined — never a
    // coined default (resolved-empty = absence); ordering is gated off below.
    // The pin binds the whole process design (design.scope:
    // "process-design") — a term of the composition, folded into
    // every agreement at checkout; the old root-order convention is dead.
    const utilityTokenPin = pickedProcessDesign
        ? readUtilityTokenPin(pickedProcessDesign.hydratedProcessDesign.processDesign.processDesignClauses ?? {}, specSource())
        : undefined;
    const sellerDefault = memberCatalog?.defaultTokenAddress as `0x${string}` | undefined;
    // What this surface already knows, offered to the format inputs as
    // one-click fills, keyed by FORMAT: the seller's declared locality to any
    // geohash-format field (a buyer collecting at the counter states origin
    // and destination as the seller's place, with no device read and no code
    // to know). Never keyed by clause or field name — a never-seen clause
    // declaring the format gets the offer.
    const sellerGeohash = memberCatalog?.geohash;
    const sellerAddressText = memberCatalog?.addressText;
    const formatPresets = useMemo(() => {
        const presets: Record<string, FormatPreset[]> = {};
        if (sellerGeohash) {
            presets.geohash = [{ label: `Use the seller's location${sellerAddressText ? ` (${sellerAddressText})` : ""}`, value: sellerGeohash }];
        }
        return presets;
    }, [sellerGeohash, sellerAddressText]);
    const [paymentPick, setPaymentPick] = useState<`0x${string}` | null>(null);
    const token = utilityTokenPin ?? paymentPick ?? sellerDefault;
    // A listed price whose seller lists in a token other than the
    // denomination is translated by the buyer: a venue quote is offered as
    // the translation, the buyer may change it, and the amount in the field
    // is what the buyer signs (its bond is twice it) and the seller
    // countersigns at /sign or declines. No rate is stored anywhere; the
    // translation lives only in the signed amount.
    // Swap-funded bond leg (buyer side): the ON-RAMP into the process
    // denomination — a buyer short of the picked/pinned token draws on
    // another of the seller's accepted tokens, and the coordinator swaps it
    // at commit time. Funding is never the order's denomination; the
    // candidate set IS the seller's acceptedTokens minus the process
    // denomination; available only once the coordinator has been read and has
    // stated its Permit2 and venue. While that read is in flight or failed,
    // the path is absent.
    const swapFunding = useSwapFunding({
        party: buyer ?? undefined,
        token: token ?? undefined,
        acceptedTokens: memberCatalog?.acceptedTokens,
    });
    const swapFundingContracts = swapFunding.contracts;
    const { candidates: fundingCandidates, fundingToken } = swapFunding;
    // The slippage margin the buyer sets in the chooser, before the quote its
    // signature binds; the bond it quotes for is known below (`marginFor`).
    const fundingMargins = useFundingMargin({
        party: buyer ?? undefined,
        token: token ?? undefined,
        fundingToken,
        fundingSymbol: fundingSymbolOf(fundingCandidates, fundingToken),
    });
    // The buyer's own amounts, per listed price, in the denomination — a
    // decimal string as typed; absent = the venue quote stands.
    const [translationEdits, setTranslationEdits] = useState<Record<string, string>>({});
    // A new denomination clears them, during render on the render it changes
    // (`useDepsChanged`).
    const tokenChanged = useDepsChanged([token]);
    if (tokenChanged) setTranslationEdits({});
    // The lead's quote basis's symbol — the token its catalog (and so the
    // cart) is priced in: read from the token, else as the seller declared it.
    const basisSymbol = useSymbolOrDeclared(sellerDefault, memberCatalog?.acceptedTokens);
    // The basis token's decimals: the cart echo shows each line as listed.
    const { decimals: basisDecimals } = useTokenDecimals(sellerDefault);
    const tokenSymbol = useSymbolOrDeclared(token, memberCatalog?.acceptedTokens);
    const {
        decimals: tokenDecimals,
        balance: tokenBalance,
        needsAuthorization: needsApproval,
        authorize: approve,
        authorizationCall: approveCall,
        authorization: { isPending: isApprovePending, isConfirming: isApproveConfirming, isSuccess: isApproveSuccess, isError: isApproveError },
        signRoot,
        signAndShare,
        quoteBuyerFunding,
        order: { step: commitStep, error: commitError, payload },
    } = useCheckout(token, orderPath ? namedPathContract(orderPath) : undefined);
    // Nothing is priced, parsed or shown as a magnitude until the chain has answered decimals().
    const decimalsReady = tokenDecimals !== undefined;
    // The buyer's GENERAL-clause field fills, nodeId → clause key → values.
    // Design time is structural: general clauses arrive
    // from the process design as `{}`; their transaction particulars are filled
    // here, at checkout. Spec-routed — the checkout names no clause.
    const [clauseFills, setClauseFills] = useState<Record<string, Record<string, Record<string, unknown>>>>({});
    // The blinding value of each private clause of each order, drawn once
    // for this draft and kept with it (`withCheckoutBlinding`), so every
    // rebuild before signing builds the same checkoutHash. A race draws
    // anew for each candidate's draft and the winner's values replace the
    // raced order's here. A failed attempt starts a new store, unless a race
    // fixed the orders: then it keeps this one (`freshBlindingStore`). A
    // race reset empties it (`raceWithFreshDraws`), and so does any change of
    // what the orders sign once a seed has left the page (`buildWalkParams`).
    const blindingKept = useRef<CheckoutFills>({});
    // The fingerprint of the signed inputs the kept seeds were drawn for,
    // once a seed has left the page (`buildWalkParams`); null before.
    const blindingFor = useRef<`0x${string}` | null>(null);

    // Clear a stale choice the seller no longer offers; auto-select the sole
    // option (a one-option dropdown is noise — the static line shows it).
    // Adjusted during render, on the render the offered slugs change
    // (`useDepsChanged`): the adjustment reads only the slugs.
    const processDesignOptionsChanged = useDepsChanged([processDesignOptions.map((o) => o.slug).join("\n")]);
    if (processDesignOptionsChanged) {
        if (selectedSlug && !processDesignOptions.some((o) => o.slug === selectedSlug)) {
            setSelectedSlug(undefined);
        }
        if (processDesignOptions.length === 1 && selectedSlug !== processDesignOptions[0].slug) {
            setSelectedSlug(processDesignOptions[0].slug);
        }
    }

    const balance = tokenBalance ?? 0n;
    const isApproving = isApprovePending || isApproveConfirming;
    const { runWithApproval } = useApproveThenAct({ needsApproval, approve, isApproveSuccess, isApproveError });
    const [checkoutError, setCheckoutError] = useState<string | null>(null);
    // Sub-orders this attempt signed and kept for the tab, not sent, by why
    // (`signAndShare`'s `onNotSent`).
    const [notSentSubOrders, setNotSentSubOrders] = useState<Partial<Record<NotSentReason, number>>>({});
    // The delivery of the signed order to an agent winner's endpoint: the
    // signature it is about to ask, or why it was not delivered.
    const [agentDelivery, setAgentDelivery] = useState<{ kind: "asking" | "failed"; line: string } | null>(null);
    // The race outcome as the page holds it, read by an attempt's failure when
    // it lands: a reset made while the attempt signed has cleared it, and the
    // outcome the attempt's render captured is then stale.
    const raceOutcomeNow = useRef(raceOutcome);
    // A won race fixed its orders' deadline, so it is read against the chain
    // before an approval leaves; any other order draws its deadline at signing.
    const readingDeadline = useRef(false);
    const raceDeadlineStands = async () => {
        if (raceOutcome) await assertDeadlineStands(publicClient, { commitDeadline: raceOutcome.deadline });
    };
    useEffect(() => {
        raceOutcomeNow.current = raceOutcome;
    }, [raceOutcome]);
    // Buyer-entered units per process design node id — the "checkout-quantity" rate
    // source's input (hours, seats, …). Read by the SAME pricing call the
    // commit walk makes, so the shown figure equals what commits.
    const [subOrderQuantities, setSubOrderQuantities] = useState<Record<string, number>>({});
    // A new process design clears the co-seller choice, during render on the render
    // it is picked (`useDepsChanged`).
    const selectedSlugChanged = useDepsChanged([selectedSlug]);
    if (selectedSlugChanged) setSellerSelection(null);
    // The clause specs the agreement terms below are read from. The cache is a
    // module singleton warmed from chain → IPFS, so a surface that only READS
    // it (getClauseSpec) renders whatever happened to be cached at that instant
    // and never re-renders when the rest lands: the terms then show as bare
    // titles with no controls, and the sign gate refuses the fields the form
    // never offered. Subscribing here both re-renders as specs resolve and
    // gives the render a `loaded` flag to hold the terms until they are real.
    const { loaded: clauseSpecsLoaded, failed: clauseSpecsFailed } = useClauseSpecs();

    // Filter cart to items from THIS merchant only — the buyer's line-item input,
    // read-only here (edited on the browse page).
    const cartItems = linesOfSeller(items, sellerAddressLower);
    // Process-design-level fills (the "process design" review group) apply to EVERY
    // node: expand them under each process design order id, the designer's values
    // the floor and the buyer's entries filling only the buyer's fields
    // (`mergeProcessDesignClauseFills`), so the walk and the price preview see one
    // merged map.
    const processDesignClauseFills = pickedProcessDesign?.hydratedProcessDesign.processDesign.processDesignClauses ?? {};
    const processDesignFills = clauseFills.processDesign ?? {};
    const mergedProcessDesignEntries = Object.fromEntries(
        (Object.keys(processDesignClauseFills) as `0x${string}`[]).map((clauseKey) => [
            clauseKey,
            mergeProcessDesignClauseFills(processDesignClauseFills[clauseKey], processDesignFills[clauseKey]),
        ]),
    );
    const mergedClauseFills: typeof clauseFills = Object.fromEntries(
        (pickedProcessDesign?.hydratedProcessDesign.processDesign.agreements ?? []).map((o, i) => {
            const nodeId = String(o.id ?? i);
            return [nodeId, { ...mergedProcessDesignEntries, ...(clauseFills[nodeId] ?? {}) }];
        }),
    );
    // A race winner's order keeps the values its draft was built with, so the
    // commit walk rebuilds the struct the winner countersigned.
    const keepRaceBlinding = (won: NonNullable<typeof raceOutcome>) => {
        Object.assign((blindingKept.current[won.nodeId] ??= {}), won.blinding);
    };
    if (raceOutcome) keepRaceBlinding(raceOutcome);
    // Where a value cannot be drawn (no Web Crypto), the page says so among
    // the refusals below and nothing is signed.
    const blindingRefusals: string[] = [];
    const expandedClauseFills: typeof clauseFills = pickedProcessDesign
        ? withCheckoutBlinding(pickedProcessDesign.hydratedProcessDesign, mergedClauseFills, specSource(), blindingKept.current, (r) => blindingRefusals.push(r))
        : mergedClauseFills;
    // The enum values each composed clause's `block.checkout.heldValues`
    // filters by what the chain in use holds (`useHeldValues`), read before
    // the form offers them; a field with no hint offers every value.
    const heldValueClauseKeys = ((): string[] => {
        if (!pickedProcessDesign) return [];
        try {
            const hydrated = pickedProcessDesign.hydratedProcessDesign;
            return [
                ...Object.keys(hydrated.processDesign.processDesignClauses ?? {}),
                ...hydrated.processDesign.agreements.flatMap((order) => Object.keys(agreementClauses(hydrated, order))),
            ];
        } catch {
            return [];
        }
    })();
    const heldValues = useHeldValues(heldValueClauseKeys, clauseSpecsLoaded);
    const subOrderPlan = (() => {
        if (!pickedProcessDesign || pickedProcessDesign.hydratedProcessDesign.processDesign.agreements.length <= 1) return [];
        try {
            return planSubOrderSellers(pickedProcessDesign);
        } catch {
            return [];
        }
    })();
    const defaultOf = (seller: string): `0x${string}` | undefined =>
        findListingByAddress(sellerCatalogs, seller)?.defaultTokenAddress as `0x${string}` | undefined;
    // Every price the plan lists, as its seller lists it: the lead's cart
    // lines, each bound contributor's catalog item (priced by the SAME
    // derivation the commit walk makes), the buyer's pick for the unbound
    // sub-orders. A race winner's price is already in the denomination, so
    // its node lists nothing here.
    const listedKit = memberCatalog && tokenDecimals !== undefined
        ? deriveKitBreakdown({
            pickedProcessDesign,
            leadAddress: memberCatalog.address as `0x${string}`,
            sellerCatalogs,
            cartTotal: 0n,
            clauseFills: expandedClauseFills,
            subOrderQuantities,
            subOrderUnitPrices: {},
            tokenDecimals,
            raceOutcome: null,
            sellerSelection: null,
        })
        : null;
    const listedPrices: ListedPrice[] = memberCatalog
        ? [
            ...cartItems.map((item): ListedPrice => ({
                key: `line:${item.catalogItemId}`,
                label: item.name,
                seller: memberCatalog.address as `0x${string}`,
                listedToken: sellerDefault,
                listedPrice: item.price,
                quantity: item.quantity,
            })),
            ...subOrderPlan.flatMap(({ node, seller }): ListedPrice[] => {
                if (!seller) return [];
                const pricing = listedKit?.rows.find((r) => r.nodeId === node.nodeId)?.pricing;
                if (!pricing?.item || pricing.issue) return [];
                return [{
                    key: `node:${node.nodeId}`,
                    label: pricing.item.name,
                    seller,
                    listedToken: defaultOf(seller),
                    listedPrice: pricing.item.price,
                    quantity: pricing.billedQuantity,
                }];
            }),
            // The buyer's pick fills every unbound sub-order the race did
            // not: one listed price, one amount.
            ...(sellerSelection && subOrderPlan.some(({ node, seller }) => !seller && !(raceOutcome && raceOutcome.nodeId === node.nodeId))
                ? [{
                    key: "pick",
                    label: sellerSelection.item.name,
                    seller: sellerSelection.seller,
                    listedToken: defaultOf(sellerSelection.seller),
                    listedPrice: sellerSelection.price,
                    quantity: 1,
                }]
                : []),
        ]
        : [];
    // The prices listed in a token other than the denomination — the ones
    // the buyer translates.
    const translated = token
        ? listedPrices.filter((l) => !!l.listedToken && !hexEqual(l.listedToken, token))
        : [];
    const translationKey = translated.length > 0 && swapFundingContracts && token
        ? `${token}|${translated.map((l) => `${l.key}:${l.listedToken}:${l.listedPrice}`).join(",")}`
        : null;
    // The venue's quotes, read for the key (`useNetworkRead`): from the render
    // the key changes in until its quotes land there is none, and an answer
    // to an earlier key is never shown. The key carries every input the
    // quotes read. Keyed on the client's chain: the wallet library keeps one
    // client per chain, so a new chain is a new client.
    const translationRead = useNetworkRead<Record<string, { result: ListedPriceTranslation | null; failed: boolean }>>(
        translationKey && publicClient && swapFundingContracts && token ? [translationKey, publicClient.chain?.id] : null,
        async () => {
            if (!publicClient || !swapFundingContracts || !token) return PENDING;
            return present(Object.fromEntries(await Promise.all(translated.map(async (l) => {
                try {
                    const result = await translateListedPrice(publicClient, swapFundingContracts.router, {
                        denomination: token,
                        listedToken: l.listedToken!,
                        listedPrice: l.listedPrice,
                    });
                    // No venue, no price from it, or nothing quoted for a price
                    // above zero: no price, the same as a failed quote.
                    if (!result || (result.amount === 0n && result.listedAmount > 0n)) return [l.key, { result: null, failed: true }] as const;
                    return [l.key, { result, failed: false }] as const;
                } catch (e) {
                    // A failed quote shows nothing; the buyer may state the amount.
                    console.warn("[CheckoutView] venue quote failed:", e);
                    return [l.key, { result: null, failed: true }] as const;
                }
            }))));
        },
    );
    // With no key there is nothing to translate; with one, no quote stands
    // until the read answers.
    const currentTranslations: Record<string, { result: ListedPriceTranslation | null; failed: boolean }> | null = !translationKey || !publicClient
        ? null
        : translationRead.status === "present" ? translationRead.value : {};
    // The buyer's amount for one translated price: what the buyer typed, else
    // the venue quote; null while neither stands (the order is held).
    const editedAmount = (key: string): bigint | null => {
        const typed = translationEdits[key];
        return typed === undefined ? null : parseSendableToken(typed, tokenDecimals);
    };
    const translatedAmount = (key: string): bigint | null =>
        translationEdits[key] !== undefined ? editedAmount(key) : currentTranslations?.[key]?.result?.amount ?? null;
    // One listed price as the amount per unit the buyer signs, in the
    // denomination: listed in the denomination, it is the price itself,
    // exactly (`listedPriceInSmallestUnit`), or null when it is no amount the
    // token carries; a missing price is never read as zero.
    const unitAmountFor = (key: string, listedPrice: string): bigint | null =>
        translated.some((l) => l.key === key) ? translatedAmount(key) : tokenDecimals === undefined ? null : listedPriceInSmallestUnit(listedPrice, tokenDecimals);
    // The listed prices no buyer can sign exactly: one outside the amount
    // grammar in any token, or, listed in the denomination, one finer than
    // its decimals. Each is refused with its item named, and holds the order.
    const unpriceableRefusals = listedPrices
        .filter((l) => !isDecimalAmountString(l.listedPrice)
            || (tokenDecimals !== undefined && !translated.includes(l) && listedPriceInSmallestUnit(l.listedPrice, tokenDecimals) === null))
        .map((l) => unpriceablePriceRefusal(displayNameForAddress(sellerCatalogs, l.seller), l.label, l.listedPrice));
    const translationHeld = translated.some((l) => translatedAmount(l.key) === null);
    // The sub-orders whose amount per unit the buyer translated — the commit
    // walk and the breakdown read the SAME map, so shown = committed.
    const subOrderUnitPrices: Record<string, bigint> = Object.fromEntries(
        translated.flatMap((l) => {
            const amount = l.key.startsWith("node:") ? translatedAmount(l.key) : null;
            return amount !== null ? [[l.key.slice("node:".length), amount] as const] : [];
        }),
    );
    // No post-place redirect: in the bilateral relay the buyer signs + shares,
    // then stays on the share panel; each order commits when its seller
    // counter-signs in their /orders list. The buyer is never the broadcaster here.

    // A failed read of the catalogs or of the seller's bound process designs
    // says that the network could not be read; one that answered with nothing
    // to read renders nothing. Neither shows "Member not found" or an empty choice set.
    // The bound designs' read in flight does not hold the page: only the catalogs' does.
    const unread = catalogsRead.status === "failed" || boundRead.status === "failed" || catalogsRead.status === "absent" || boundRead.status === "absent"
        ? unreadOf([catalogsRead, boundRead]).status
        : catalogsRead.status === "pending" ? "pending" : null;
    if (unread) return <PageUnread status={unread} what="the seller and its process designs" testId="checkout-read-failed" eyebrow="Checkout" />;

    if (!memberCatalog) return <MemberNotFound address={sellerAddressLower} />;

    // Sub-orders the adopting seller's catalog leaves UNBOUND take the buyer's
    // checkout-time choice; bound sub-orders keep the catalog's designation
    // (seller-assigned). The fill mechanism is DERIVED from binding state +
    // composition — there is no coordination field.
    const unboundSubOrders = subOrderPlan.filter((p) => !p.seller);
    // A clause of any order (root, bound or unbound sub-order) that declares
    // `block.design.composes` with composition fields asks for inputs to a
    // contract call at checkout. This frontend performs no such call, and the
    // fields are never signed, so the page asks for none of them and holds
    // the order on none: it says so in one line per clause. A composition
    // with no fields (a forum linked from `forumUrl` after the commit) is
    // performed elsewhere and gets no line. Read off the spec, naming no
    // clause and no interface.
    const unperformedCompositions = ((): UnperformedComposition[] => {
        if (!pickedProcessDesign) return [];
        const out = new Map<string, UnperformedComposition>();
        for (const order of pickedProcessDesign.hydratedProcessDesign.processDesign.agreements) {
            for (const cid of Object.keys(agreementClauses(pickedProcessDesign.hydratedProcessDesign, order))) {
                const spec = getClauseSpec(cid);
                const composes = spec?.block?.design.composes;
                if (composes && spec.block!.checkout.compositionFields.length > 0 && !out.has(cid)) {
                    out.set(cid, { clauseKey: cid, title: spec.title, interface: composes.interface });
                }
            }
        }
        return [...out.values()];
    })();
    // A composition never supplies a co-seller. So every unbound sub-order is
    // the buyer's pick.
    const buyerPickSubOrders = unboundSubOrders;
    const buyerChoosesCoSeller = buyerPickSubOrders.length > 0;
    // The connected buyer is also the seller of an order of this checkout:
    // the lead, a bound co-seller, or the co-seller the buyer picked. The
    // Core and the SDK admit such an order; this frontend's accept does not
    // (`awaitsOwnSellerSignature`), so the page says so before the first
    // signature prompt. It refuses nothing: the signed order still leaves
    // the page.
    const buyerSellsAnOrder = !!buyer && (
        hexEqual(buyer, memberCatalog?.address ?? sellerAddressLower)
        || subOrderPlan.some(({ seller }) => hexEqual(buyer, seller))
        || hexEqual(buyer, sellerSelection?.seller)
        || hexEqual(buyer, raceOutcome?.selection.seller)
    );
    // Ready to place when a profile-bound process design is resolved (chosen, when the
    // seller offers more than one) and any buyer-chosen co-seller is selected.
    const orderReady = !!pickedProcessDesign
        && !!token
        && decimalsReady
        && !translationHeld
        && (!buyerChoosesCoSeller || !!sellerSelection || !!raceOutcome);
    // The root order carries the design-time clauses the buyer is bonding to.
    // Surfaced inline below so the buyer reviews the terms before placing the
    // order; the final per-order sign confirmation is the shared agreement-preview
    // gate (the same one the seller's accept uses).
    // The root is the SDK's (`rootAgreementOf`); a design with none has no
    // root to review, and the place-order handler refuses it.
    const pickedRoot = (() => {
        if (!pickedProcessDesign) return undefined;
        try { return rootAgreementOf(pickedProcessDesign.hydratedProcessDesign.processDesign); } catch { return undefined; }
    })();
    // A line's amount, or null while its translated price is unknown (no
    // quote, nothing typed) — never 0: the price summary and the commit are
    // both held until every amount stands.
    const cartUnitAmount = (item: (typeof cartItems)[number]): bigint | null =>
        unitAmountFor(`line:${item.catalogItemId}`, item.price);
    const cartTotal = cartItems.reduce<bigint | null>((sum, item) => {
        const amount = cartUnitAmount(item);
        return sum === null || amount === null ? null : sum + amount * BigInt(item.quantity);
    }, 0n);
    // The buyer's pick for an unbound sub-order, at the amount the buyer
    // signs for it (translated when its seller lists in another token).
    const pickedUnitAmount = sellerSelection ? unitAmountFor("pick", sellerSelection.price) : null;
    const pickedSelection = sellerSelection && pickedUnitAmount !== null
        ? { ...sellerSelection, price: tokenFigure(pickedUnitAmount, tokenDecimals) }
        : null;

    // Multi-order price transparency — derived in lib/checkout/checkoutDerivations
    // from the SAME plans + fills the commit walks, memoized here.
    // Plain call (not useMemo): this section sits below the page's early
    // returns, where hooks can't run — and the pre-extraction code
    // recomputed per render too. The win is the PURITY, in lib.
    const kitBreakdown = cartTotal === null || tokenDecimals === undefined ? null : deriveKitBreakdown({
        pickedProcessDesign,
        leadAddress: memberCatalog.address as `0x${string}`,
        sellerCatalogs,
        cartTotal,
        clauseFills: expandedClauseFills,
        subOrderQuantities,
        subOrderUnitPrices,
        tokenDecimals,
        raceOutcome,
        sellerSelection: pickedSelection,
    });

    // The buyer commits EVERY order in the plan (buyer == rootBuyer on each
    // — the star shape): 2× payment locked per order, payment to that
    // order's seller, the rest refunded. Aggregate over the WHOLE
    // plan — a root-only figure under-reports every multi-order checkout.
    // Null while any amount is unknown or any breakdown row is refused:
    // nothing is shown or locked on it.
    const planTotal: bigint | null = kitBreakdown ? kitBreakdown.total : cartTotal;
    const lockedTotal: bigint | null = planTotal === null
        ? null
        : planTotal > 0n ? calculateBonds(planTotal, planTotal).buyerBond : 0n;
    const hasInsufficientBalance = !!buyer && shortOfBond(tokenBalance, lockedTotal);
    // What the buyer lacks of the process's lock, in its token: derived from
    // the balance read and the whole process's lock, and null while either is
    // unknown (a failed read or one in flight) or decimals() has not answered.
    const buyerShortfall = buyer ? bondShortfall(tokenBalance, lockedTotal, tokenDecimals) : null;
    // Each order's buyer bond, one swap leg each. Every leg draws on the same
    // funding token and pulls its own cap from the one Permit2 allowance, so
    // the cap the panel asks the buyer to authorize is the sum of each leg's
    // own cap, quoted the way the legs are (`quoteBuyerFunding`).
    const buyerBonds = buyerBondLegs(kitBreakdown, lockedTotal);
    const buyerMargin = fundingMargins.marginFor(buyerBonds);
    // Where the chosen funding token stands with Permit2 against the swap's
    // maximum input (the funding token's units, not the bond's) — the one
    // derived state the funding panel shows and the place-order button obeys.
    const buyerFunding = swapFunding.authorizationFor(buyerMargin.maxInput);
    const marginHeld = marginHolds(fundingToken, buyerMargin);
    const buyerFundingRequest = fundingRequestOf(fundingToken, buyerMargin, swapFunding.allowance);

    // Every order in the process design — root + sub-orders — surfaced for review:
    // the buyer signs and bonds ALL of them. Each clause renders its COMPOSED
    // values (the terms the buyer is agreeing to), spec-driven.
    const agreementGroups = deriveAgreementGroups({
        pickedProcessDesign,
        leadAddress: memberCatalog.address as `0x${string}`,
        sellerCatalogs,
    });
    // The REQUIRED terms the buyer still has to fill — the same required-ness
    // the off-chain validator applies at the sign gate, applied HERE so the
    // button never promises what the validator will refuse, and so the buyer
    // reads which term is missing instead of a spec path.
    const missingFills = unfilledRequiredFills(agreementGroups, clauseFills);
    // The terms are placeable when their specs are real (not a half-warm cache)
    // and every required field is filled.
    const termsReady = clauseSpecsLoaded && missingFills.length === 0;

    // Mass and volume are declared in grams and millilitres; a seller that
    // declares no unit system has them shown as declared, which is the metric form.
    const cartUnitSystem = memberCatalog.unitSystem ?? "metric";
    const catalogItemOf = (catalogItemId: string) => memberCatalog.items.find((m) => m.id === catalogItemId);
    // A measure is read off the catalog item's own typed property, never by a quoted name.
    const cartMeasure = (measureOf: (catalogItem: NonNullable<typeof memberCatalog>["items"][number]) => number | undefined) =>
        cartItems.reduce((sum, cartItem) => {
            const catalogItem = catalogItemOf(cartItem.catalogItemId);
            return sum + ((catalogItem && measureOf(catalogItem)) || 0) * cartItem.quantity;
        }, 0);
    const cartMassGrams = cartMeasure((catalogItem) => catalogItem.massGrams);
    const cartVolumeMl = cartMeasure((catalogItem) => catalogItem.volumeMl);

    // ONE walk-params construction — the race's dry draft walks and the final
    // commit walk MUST build from identical inputs (the walk's digest
    // assertion refuses a drift), so both read this single builder. Null until
    // the prerequisites the checkout guards on are present. The inputs carry
    // no buyer: the page reads the walk's refusals before any wallet connects.
    const walkInputsFrom = (
        fills: typeof clauseFills,
        outcome: typeof raceOutcome,
    ): Omit<ProcessDesignCheckoutParams, "buyer"> | null => {
        if (!pickedProcessDesign || !token || tokenDecimals === undefined || cartTotal === null) return null;
        // A pick whose amount does not stand (unpriceable, or its translation
        // not yet known) leaves nothing to walk.
        if (buyerChoosesCoSeller && sellerSelection && !pickedSelection) return null;
        const manualSelections = buyerChoosesCoSeller && pickedSelection
            ? Object.fromEntries(buyerPickSubOrders.map(({ node }) => [
                node.nodeId,
                {
                    seller: pickedSelection.seller,
                    price: pickedSelection.price,
                    item: { id: pickedSelection.item.id, name: pickedSelection.item.name },
                },
            ]))
            : {};
        // A race winner overlays the manual pick for its node — the pick IS
        // the winner; its price is already in the process denomination.
        const selections = {
            ...manualSelections,
            ...(outcome ? { [outcome.nodeId]: outcome.selection } : {}),
        };
        return {
            leadSellerAddress: memberCatalog.address as `0x${string}`,
            token,
            payment: cartTotal,
            lineItems: cartItems.map((item) => ({
                itemId: item.catalogItemId,
                name: item.name,
                quantity: item.quantity,
                // Cart prices were snapshotted in the seller's default;
                // the committed unit price is the buyer's amount in the
                // process denomination.
                unitPrice: cartUnitAmount(item)!.toString(),
                // The catalog item as the seller lists it now: a composed
                // clause's declared catalog measures read from it.
                catalogItem: catalogItemOf(item.catalogItemId),
                clauseValues: item.clauseValues,
            })),
            processDesign: pickedProcessDesign,
            sellerCatalogs,
            tokenDecimals,
            subOrderSelections: Object.keys(selections).length > 0 ? selections : undefined,
            subOrderQuantities,
            subOrderUnitPrices: Object.keys(subOrderUnitPrices).length > 0 ? subOrderUnitPrices : undefined,
            clauseFills: fills,
        };
    };
    const walkInputs = () => walkInputsFrom(expandedClauseFills, raceOutcome);
    // The walk's params, for the one act that sends seeds out of the page:
    // a race's drafts, or an attempt's signatures. The kept seeds stand only
    // for the exact orders they were drawn for, so they are bound to a
    // fingerprint of everything the orders sign apart from the seeds and the
    // race (`signedInputsOf`, read from the very inputs the walk receives).
    // Whatever changed what an order signs since the seeds last left, by any
    // setter of this page, empties the store, so every order draws anew, and
    // resets the race the old orders won (`race` is then null). One check,
    // at the one place seeds leave, so a setter added later cannot pass it.
    const buildWalkParams = (): { params: ProcessDesignCheckoutParams; race: typeof raceOutcome } | null => {
        const unseeded = walkInputsFrom(mergedClauseFills, null);
        if (!buyer || !unseeded || !orderPath || !pickedProcessDesign) return null;
        const bound = seedsForSignedInputs(
            { fills: blindingKept.current, signedInputs: blindingFor.current },
            signedInputsOf({ ...unseeded, buyer }),
        );
        if (bound.changed && raceOutcomeNow.current) race.reset();
        blindingKept.current = bound.fills;
        blindingFor.current = bound.signedInputs;
        const outcome = bound.changed ? null : raceOutcome;
        if (outcome) keepRaceBlinding(outcome);
        const fills = withCheckoutBlinding(pickedProcessDesign.hydratedProcessDesign, mergedClauseFills, specSource(), blindingKept.current);
        const inputs = walkInputsFrom(fills, outcome);
        return inputs ? { params: { ...inputs, buyer, path: orderPath }, race: outcome } : null;
    };
    // Every refusal the checkout walk would make, read before the click: a
    // breakdown row that cannot be priced (its own sentence) and a required
    // catalog measure the order's items do not supply (the walk's sentence,
    // from the walk's own resolution). Any one holds the place-order button.
    const walkInputsNow = walkInputs();
    const checkoutRefusals = [
        ...blindingRefusals,
        ...unpriceableRefusals,
        ...(kitBreakdown?.refusals ?? []),
        ...(walkInputsNow ? checkoutMeasureRefusals(walkInputsNow) : []),
    ];

    // Start the race for the first unbound sub-order — the raced position.
    // Racing several positions is sequential: each winner enters the
    // selections before the next race starts. Window, candidate count, and
    // the quotes-leg ceiling all arrive from the panel — checkout-time buyer
    // policy, never stored; the buyer can always close early.
    // "Race again" and "Try again" clear the race, and a new race sends new
    // drafts with new salts. Those drafts must share no private leaf with
    // the structs the last race's candidates hold, so the reset empties the
    // store and every order draws anew. A failed checkout attempt after a
    // race keeps the store instead (`freshBlindingStore`).
    const raceWithFreshDraws: typeof race = {
        ...race,
        reset: () => {
            blindingKept.current = {};
            blindingFor.current = null;
            race.reset();
        },
    };
    const setClauseFill = (nodeId: string, clauseKey: string, field: string, value: unknown) =>
        setClauseFills((prev) => ({
            ...prev,
            [nodeId]: {
                ...prev[nodeId],
                [clauseKey]: { ...prev[nodeId]?.[clauseKey], [field]: value },
            },
        }));
    const handleRaceStart = (policy: RaceStartPolicy) => {
        const built = buildWalkParams();
        const racedNode = buyerPickSubOrders[0]?.node;
        if (!built || !racedNode) return;
        const ceiling = policy.ceiling === undefined ? undefined : parseSendableToken(policy.ceiling, tokenDecimals);
        if (ceiling === null) return;
        void race.start({
            checkout: built.params,
            racedNodeId: racedNode.nodeId,
            windowMs: policy.windowMs,
            maxCandidates: policy.maxCandidates,
            quote: ceiling === undefined ? undefined : { ceiling },
        });
    };

    const executeCheckout = async () => {
        if (!buyer) {
            setCheckoutError("Connect your wallet to place an order.");
            return;
        }
        if (cartItems.length === 0) return;
        if (!orderReady) {
            setCheckoutError("Choose how you'd like to order before placing it.");
            return;
        }
        const leadSellerAddress = memberCatalog.address as `0x${string}`;
        // Every order commits against a published, profile-bound process design — no
        // synthesized fallback. `orderReady` already guarantees this; assert it
        // for the type. FigaroCore sees a linear commit chain; the parent edges
        // are off-chain topology reconstructed from the process design.
        if (!pickedProcessDesign) {
            setCheckoutError("This seller has no published process design to order from.");
            return;
        }
        // `pickedRoot` (computed in render scope) carries the design-time clause
        // choices, spread verbatim — the checkout names no clause.
        if (!pickedRoot) {
            setCheckoutError("This process design has no root order.");
            return;
        }
        try {
            setCheckoutError(null);
            setNotSentSubOrders({});
            setAgentDelivery(null);
            // No declared denomination ⇒ no order (resolved-empty = absence).
            // orderReady already gates the button; this guards the path + narrows the type.
            if (!token) { setCheckoutError("This seller hasn't set a denomination."); return; }
            // The whole commit algorithm — root prepare/validate, the bilateral
            // single-order relay, or the multi-order walk (sub-orders signed +
            // relayed to their bound sellers, root through the buyer-share-panel
            // last) — lives in lib/checkout/processDesignCheckout. The surface keeps
            // guards and error display only. A completed race adds its
            // reproduction inputs (fixed salts + deadline) and the winner's
            // countersignature.
            const built = buildWalkParams();
            if (!built) { setCheckoutError("The order inputs are incomplete."); return; }
            // The terms changed after a race was won: the winner countersigned
            // the old orders, so the race was reset and the buyer races again.
            if (raceOutcome && !built.race) { setCheckoutError("The order changed after the race was won, so the race was reset: race again."); return; }
            const walkParams = built.params;
            // Every order's swap pulls its own cap from the one Permit2
            // allowance, so this attempt's legs are quoted together once
            // every order is built, before the first signature, and their
            // sum is checked against the allowance there; each sign then
            // takes its order's quote.
            let attemptFunding: BuyerFundingRequest | undefined;
            await executeProcessDesignCheckout(
                raceOutcome
                    ? {
                        ...walkParams,
                        salt: raceOutcome.salt,
                        deadline: raceOutcome.deadline,
                        subOrderRace: { [raceOutcome.nodeId]: raceOutcome.race },
                    }
                    : walkParams,
                {
                    chainId,
                    readResolveCap: async () => {
                        if (!publicClient) throw new Error("No chain connection — cannot verify the resolve ceiling.");
                        return maxOrdersResolvablePerProcess(publicClient);
                    },
                    prepareSignatures: async (previews) => {
                        attemptFunding = buyerFundingRequest ? await quoteBuyerFunding(previews, buyerFundingRequest) : undefined;
                    },
                    // The buyer's funding choice binds here: every order the
                    // walk signs (root and sub-orders alike) carries its own
                    // witness-signed swap leg when a funding token is chosen.
                    signRoot: (p) => signRoot(p, attemptFunding),
                    // An AGENT winner (declared services.rest) also receives the
                    // commit-ready payload at its endpoint — a wallet with no
                    // browser open still gets its order and broadcasts itself.
                    // The channel relay still goes out; dual delivery is
                    // harmless and the endpoint failing never blocks checkout,
                    // but the page says why it failed.
                    signAndShare: async (p, opts) => {
                        const payload = await signAndShare(p, attemptFunding, {
                            ...opts,
                            onNotSent: (_p, reason) => setNotSentSubOrders((n) => ({ ...n, [reason]: (n[reason] ?? 0) + 1 })),
                        });
                        // Sealed to the winner's published key; a winner with
                        // none is sent nothing.
                        if (opts?.sellerSig && raceOutcome?.endpoint && hexEqual(p.commitment.seller, raceOutcome.selection.seller)) {
                            await postToAgentEndpoint(raceOutcome.endpoint, payload, {
                                readProfile: (member) => readCheckedMemberProfile(publicClient, chainId, member),
                                holder: { address: p.commitment.buyer, chainId },
                                signer: handoffSigner,
                                // Stated before the wallet asks.
                                beforeReplyKeySignature: async () => {
                                    setAgentDelivery({ kind: "asking", line: AGENT_DELIVERY_SIGNATURE_LINE });
                                    await sleep(0);
                                },
                            }).then(
                                () => setAgentDelivery(null),
                                (cause: unknown) => setAgentDelivery({ kind: "failed", line: agentDeliveryFailureLine(cause) }),
                            );
                        }
                        return payload;
                    },
                },
            );
        } catch (cause: unknown) {
            // A retry with no race outcome draws new blinding values for every
            // order, since an order this attempt signed and relayed may be in
            // a seller's hands. After a race, the salts and the deadline are
            // fixed, so the retry keeps every value and rebuilds the same
            // orders (`freshBlindingStore`). The outcome is read as it stands
            // when the attempt fails, so a reset made meanwhile keeps the
            // store empty.
            blindingKept.current = freshBlindingStore(blindingKept.current, raceOutcomeNow.current);
            if (!raceOutcomeNow.current) blindingFor.current = null;
            const msg = extractErrorMessage(cause, "Signing failed");
            setCheckoutError(msg);
        }
    };

    const handlePlaceOrder = () => {
        if (!buyer) {
            connectInjected();
            return;
        }
        if (cartItems.length === 0 || lockedTotal === null) return;
        if (hasInsufficientBalance && !fundingToken) {
            setCheckoutError(
                `Insufficient balance. Required: ${tokenFigure(lockedTotal, tokenDecimals)}, available: ${tokenFigure(balance, tokenDecimals)}`
                + (fundingCandidates.length > 0 ? " — or fund your bond from another accepted token below." : ""),
            );
            return;
        }
        if (fundingBlocksTheAct(buyerFunding)) {
            setCheckoutError("Authorize the funding token first: at commit, Permit2 pulls the swap's maximum input of it, and what the swap does not use comes back to you, so the approval below must cover that maximum.");
            return;
        }
        if (marginHeld) return;
        if (!orderPath) {
            setCheckoutError(NO_SHARED_PATH);
            return;
        }
        if (orderPath === "batch" && fundingToken) {
            setCheckoutError("A bond funded by a swap is committed through FigaroCore, so it is offered on the direct path alone. Pick the direct path, or fund the bond in the process token.");
            return;
        }
        setCheckoutError(null);
        const approveAndPlace = () => {
            try {
                runWithApproval(lockedTotal, () => void executeCheckout());
            } catch {
                setCheckoutError("Payment authorization failed. Please try again.");
            }
        };
        if (!raceOutcome || !needsApproval(lockedTotal)) {
            approveAndPlace();
            return;
        }
        if (readingDeadline.current) return;
        readingDeadline.current = true;
        void raceDeadlineStands()
            .then(approveAndPlace, (cause: unknown) => setCheckoutError(extractErrorMessage(cause, "Signing failed")))
            .finally(() => { readingDeadline.current = false; });
    };

    // Place-order accepts a NEW order only from a clean slate. Every
    // in-flight state (signing → awaiting-counter → ready → broadcasting)
    // AND the completed one (done) keep the button disabled — re-clicking
    // would sign a SECOND commitment for the same cart. A fresh order
    // starts from the browse page (new cart, fresh mount); `error`
    // re-enables for retry.
    const placingOrder = commitStep !== "idle" && commitStep !== "error";

    return (
        <div data-testid="checkout-view" data-seller-address={sellerAddressLower} className="container mx-auto px-6 py-10 max-w-2xl space-y-6">
            <div>
                <Link href={sellerPageHref(sellerAddressLower)} className="text-sm text-ink-muted hover:text-ink-primary">
                    ← Back to {memberCatalog.name}
                </Link>
            </div>

            <header className="space-y-1">
                <p className="text-xs font-semibold text-ink-muted">Checkout</p>
                <h1 className="text-2xl font-bold text-ink-primary">Order from {memberCatalog.name}</h1>
            </header>

            <PublishTargetNotice />

            <section
                className="rounded-lg border border-default bg-paper p-5 space-y-4"
                data-testid="checkout-cart"
            >
                {cartItems.length === 0 ? (
                    <p className="text-sm text-ink-muted">
                        Your cart is empty.{" "}
                        <Link href={sellerPageHref(sellerAddressLower)} className={BODY_LINK}>
                            Browse {memberCatalog.name}&apos;s catalog
                        </Link>{" "}
                        to add items.
                    </p>
                ) : (
                    <>
                        {/* Read-only line items — the buyer's selection, edited on browse. */}
                        <CartLineList items={cartItems} decimals={basisDecimals} tokenSymbol={basisSymbol} emphasizePrice />

                        {/* THE PAYMENT TOKEN — the buyer's pick from the seller's
                            accepted array (the social layer). The pick IS the
                            process denomination: recorded in the commitment,
                            bonded 2×, received by the seller. A price listed in
                            another token is translated below. A designer's
                            denomination pin replaces the pick entirely; a
                            single-entry array offers no choice. */}
                        {!utilityTokenPin && token && (memberCatalog?.acceptedTokens?.length ?? 0) > 1 && (
                            <div className="border-t border-default pt-3 space-y-1" data-testid="payment-token-picker">
                                <p className="text-xs font-semibold text-ink-muted">Pay in</p>
                                <div className="flex flex-wrap gap-3 text-sm">
                                    {memberCatalog!.acceptedTokens!.map((t) => (
                                        <label key={t.address} className="flex items-center gap-1.5 cursor-pointer">
                                            {/* Raw: a radio, which the Input primitive does not model. */}
                                            <input
                                                type="radio"
                                                name="payment-token"
                                                data-testid={`payment-token-${t.symbol}`}
                                                checked={hexEqual(token, t.address)}
                                                onChange={() => setPaymentPick(
                                                    sellerDefault && hexEqual(t.address, sellerDefault)
                                                        ? null
                                                        : (t.address as `0x${string}`),
                                                )}
                                            />
                                            <span>{t.symbol}</span>
                                            {sellerDefault && hexEqual(t.address, sellerDefault) && (
                                                <span className="text-xs text-ink-muted">(list price)</span>
                                            )}
                                        </label>
                                    ))}
                                </div>
                            </div>
                        )}
                        {utilityTokenPin && (
                            <p className="text-xs text-ink-muted border-t border-default pt-3" data-testid="payment-token-pinned">
                                This process design is denominated by design{tokenSymbol ? ` — every bond and payment moves in ${tokenSymbol}` : ""}.
                            </p>
                        )}
                        {/* The translation, when a seller lists in a token
                            other than the denomination: per listed price, the
                            listed figure, the venue quote offered in the
                            denomination with its source, and the field holding
                            the amount the buyer signs — the quote until the
                            buyer changes it. The seller countersigns that
                            amount at /sign, beside its listed price, or
                            declines. */}
                        {translated.length > 0 && (
                            <div className="border-t border-default pt-3 space-y-3 text-xs" data-testid="payment-translation">
                                <p className="text-ink-muted">
                                    Listed in another token; you pay in {tokenSymbol || "the denomination"}. Each
                                    amount below is yours to sign — the venue&apos;s quote until you change it — and
                                    the seller countersigns it or declines.
                                </p>
                                {translated.map((l) => {
                                    const listedSymbol = findListingByAddress(sellerCatalogs, l.seller)?.acceptedTokens
                                        ?.find((t) => !!l.listedToken && hexEqual(t.address, l.listedToken))?.symbol ?? "";
                                    const quote = currentTranslations?.[l.key];
                                    const typed = translationEdits[l.key];
                                    const shown = typed ?? (quote?.result ? tokenFigure(quote.result.amount, tokenDecimals) : "");
                                    return (
                                        <div key={l.key} className="space-y-1" data-testid={`payment-translation-${l.key}`}>
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="text-ink-body">
                                                    {l.label}{l.quantity > 1 ? ` × ${l.quantity}` : ""} · {displayNameForAddress(sellerCatalogs, l.seller)} lists{" "}
                                                    <span className="tabular-nums" data-testid={`payment-translation-listed-${l.key}`}>{l.listedPrice}</span>{" "}
                                                    {listedSymbol}
                                                </span>
                                                <label className="flex items-center gap-1.5 text-ink-body">
                                                    <Input
                                                        type="text"
                                                        inputMode="decimal"
                                                        value={shown}
                                                        onChange={(e) => setTranslationEdits((prev) => ({ ...prev, [l.key]: e.target.value }))}
                                                        className="w-28 rounded px-2 py-1 text-right tabular-nums"
                                                        aria-label={`Amount you sign for ${l.label}, in ${tokenSymbol}`}
                                                        data-testid={`payment-translation-amount-${l.key}`}
                                                    />
                                                    <span>{tokenSymbol}{l.quantity > 1 ? " each" : ""}</span>
                                                </label>
                                            </div>
                                            {swapFunding.contractsRead.status === "pending" ? null : !swapFundingContracts ? (
                                                <p className="text-ink-muted" data-testid={`payment-translation-source-${l.key}`}>
                                                    No venue is configured to quote it; state the amount yourself.
                                                </p>
                                            ) : quote?.failed ? null : quote?.result ? (
                                                <p className="text-ink-muted" data-testid={`payment-translation-source-${l.key}`}>
                                                    Quote: {l.listedPrice} {listedSymbol} ={" "}
                                                    <span className="tabular-nums" data-testid={`payment-translation-quote-${l.key}`}>
                                                        {tokenFigure(quote.result.amount, tokenDecimals)}
                                                    </span>{" "}
                                                    {tokenSymbol}, from the {quote.result.source.venue} venue at{" "}
                                                    <span className="font-mono">{truncateHex(quote.result.source.router)}</span>.
                                                </p>
                                            ) : (
                                                <p className="text-ink-muted">Reading a quote…</p>
                                            )}
                                            {typed !== undefined && editedAmount(l.key) === null && (
                                                <p className="text-error-fg" data-testid={`payment-translation-invalid-${l.key}`}>
                                                    {typedAmountRefusal(typed, tokenDecimals) ?? `Enter the amount you sign, in ${tokenSymbol || "the token you pay in"}.`}
                                                </p>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        )}

                        {/* The rows show while any is refused (each says why);
                            the total and the locked figure do not. */}
                        {(kitBreakdown || (planTotal !== null && lockedTotal !== null)) && <div className="border-t border-default pt-3 space-y-1.5 text-sm">
                            {kitBreakdown ? (
                                <div className="space-y-1" data-testid="cart-contributor-breakdown">
                                    {kitBreakdown.rows.map((row, i) => (
                                        <div key={i}>
                                            <div className="flex justify-between">
                                                <span className="text-ink-body">{row.name}</span>
                                                {/* A refused order has no payment: the walk
                                                    refuses it, so no figure (a zero) stands
                                                    for it. */}
                                                {!row.refusal && (
                                                    <span className="text-ink-primary tabular-nums" data-testid={`kit-row-payment-${row.nodeId ?? "lead"}`}>
                                                        {tokenFigure(row.payment, tokenDecimals)}
                                                    </span>
                                                )}
                                            </div>
                                            {row.refusal && (
                                                <p className="text-xs text-error-fg" data-testid={`kit-row-refusal-${row.nodeId}`}>
                                                    {row.refusal}
                                                </p>
                                            )}
                                            {/* Rate derivation — the P&L shows HOW the figure was
                                                priced before the buyer signs it. Billed per started
                                                unit; the same numbers commit as the line item. */}
                                            {row.pricing?.item?.pricingPolicy === "rate" && !row.pricing.issue && (
                                                <div
                                                    className="flex justify-between text-xs text-ink-muted"
                                                    data-testid={`rate-derivation-${row.nodeId}`}
                                                >
                                                    <span>
                                                        {row.pricing.resolvedUnits !== null && row.pricing.resolvedUnits !== row.pricing.billedQuantity
                                                            ? `${row.pricing.resolvedUnits.toFixed(2)} ${row.pricing.item.rateUnit ?? "unit"} → billed ${row.pricing.billedQuantity}`
                                                            : `billed ${row.pricing.billedQuantity} ${row.pricing.item.rateUnit ?? "unit"}`}
                                                        {" × "}
                                                        {tokenFigure(row.pricing.unitPrice, tokenDecimals)}
                                                        {tokenSymbol ? ` ${tokenSymbol}` : ""}/{row.pricing.item.rateUnit ?? "unit"}
                                                    </span>
                                                </div>
                                            )}
                                            {row.pricing?.item?.rateQuantitySource === CHECKOUT_QUANTITY_SOURCE && (
                                                <label className="mt-1 flex items-center justify-between gap-2 text-xs text-ink-body">
                                                    <span>{row.pricing.item.rateUnit ?? "unit"}s</span>
                                                    <Input
                                                        type="number"
                                                        min={1}
                                                        step={1}
                                                        value={subOrderQuantities[row.nodeId!] ?? ""}
                                                        placeholder="1"
                                                        onChange={(e) => {
                                                            const n = Number(e.target.value);
                                                            setSubOrderQuantities((prev) => ({
                                                                ...prev,
                                                                [row.nodeId!]: Number.isFinite(n) && n > 0 ? n : 0,
                                                            }));
                                                        }}
                                                        className="w-20 rounded px-2 py-1 text-right"
                                                        data-testid={`rate-quantity-input-${row.nodeId}`}
                                                    />
                                                </label>
                                            )}
                                        </div>
                                    ))}
                                    {kitBreakdown.total !== null && (
                                        <div className="flex justify-between border-t border-default pt-1.5 font-medium">
                                            <span className="text-ink-body">Total to all sellers</span>
                                            <span className="text-ink-primary tabular-nums" data-testid="cart-kit-total">
                                                {tokenFigure(kitBreakdown.total, tokenDecimals)}
                                            </span>
                                        </div>
                                    )}
                                    {/* A quote of the payment alone, never of a bond. */}
                                    <PaymentQuoteLine token={token} amount={kitBreakdown.total} router={swapFundingContracts?.router} />
                                </div>
                            ) : planTotal !== null && (
                                <>
                                    <div className="flex justify-between">
                                        <span className="text-ink-body">Payment to seller</span>
                                        <span className="text-ink-primary tabular-nums">
                                            {tokenFigure(planTotal, tokenDecimals)}
                                        </span>
                                    </div>
                                    {/* A quote of the payment alone, never of a bond. */}
                                    <PaymentQuoteLine token={token} amount={planTotal} router={swapFundingContracts?.router} />
                                </>
                            )}
                            {/* The doubling on ONE line. Split across a payment
                                row and a bond row it read as 1:1 — the eye takes
                                "payment X · bond X" and stops, against copy that
                                says twice the payment. The arithmetic is stated
                                where the figure is, in the lexicon's words: the
                                bond is the whole locked figure, 2X; at resolution
                                X of it TRANSFERS and the rest is REFUNDED. The total keeps its own testid as a
                                bare number — specs read it. */}
                            {planTotal !== null && lockedTotal !== null && <>
                                <div className="flex justify-between border-t border-default pt-1.5 font-semibold">
                                    <span className="text-ink-primary">Locked at commit</span>
                                    <span className="text-ink-primary tabular-nums" data-testid="checkout-locked-total">
                                        {tokenFigure(lockedTotal, tokenDecimals)}
                                    </span>
                                </div>
                                <p className="text-xs text-ink-body leading-relaxed" data-testid="checkout-bond-arithmetic">
                                    Your bond is {tokenFigureWithSymbol(lockedTotal, tokenDecimals, tokenSymbol)}, twice the
                                    {kitBreakdown ? " total" : " payment"}. When you resolve, {tokenFigure(planTotal, tokenDecimals)} of it transfers to
                                    {kitBreakdown ? " the sellers" : " the seller"}, and the other{" "}
                                    {tokenFigure(planTotal, tokenDecimals)} is refunded to you in the same transaction.
                                </p>
                            </>}
                            <p className="text-[11px] text-ink-muted pt-1.5 leading-relaxed" data-testid="checkout-bond-rationale">
                                Both you and the seller lock a bond against this trade, so performing is the
                                seller&apos;s best move as long as you resolve once it has performed and not
                                before — no arbitrator, no timeout. You alone resolve it; your bond is refunded
                                less the price above when you do.
                            </p>
                            {(cartMassGrams > 0 || cartVolumeMl > 0) && (
                                <div
                                    className="flex justify-between text-[11px] text-ink-muted pt-1.5 border-t border-default"
                                    data-testid="cart-logistics-total"
                                >
                                    <span>Shipment</span>
                                    <span className="tabular-nums">
                                        {cartMassGrams > 0 ? formatMass(cartMassGrams, cartUnitSystem) : ""}
                                        {cartMassGrams > 0 && cartVolumeMl > 0 ? " · " : ""}
                                        {cartVolumeMl > 0 ? formatVolume(cartVolumeMl, cartUnitSystem) : ""}
                                    </span>
                                </div>
                            )}
                        </div>}

                        {/* Inline agreement terms — the clauses the buyer is
                            bonding to, read straight from the process design. A pre-sign
                            review; the per-order wallet sign is then confirmed in
                            the shared agreement-preview modal. */}
                        {agreementGroups.length > 0 && (
                            <div className="space-y-2 border-t border-default pt-3" data-testid="checkout-agreement-terms">
                                <p className="text-xs font-semibold text-ink-muted">Agreement</p>
                                {/* Held until the specs are real: read against a
                                    half-warm cache a clause has no fields, so it
                                    renders as a bare title with no controls and
                                    the sign gate then refuses the terms the form
                                    never offered. */}
                                {!clauseSpecsLoaded && !clauseSpecsFailed && (
                                    <p className="text-xs text-ink-muted" data-testid="checkout-terms-loading">
                                        Reading the clause specs these terms are written in…
                                    </p>
                                )}
                                {clauseSpecsLoaded && agreementGroups.map((group) => (
                                    <div key={group.key} className="space-y-0.5" data-testid={`agreement-order-${group.key}`}>
                                        {agreementGroups.length > 1 && (
                                            <p className="text-[11px] font-medium text-ink-muted">{group.label}</p>
                                        )}
                                        <ul className="text-xs text-ink-body space-y-0.5">
                                            {group.clauses.map(({ clauseKey, values, data, fields, fillable }) => {
                                                const spec = getClauseSpec(clauseKey);
                                                const specFields = spec?.fields ?? [];
                                                return (
                                                <li key={clauseKey} data-testid={`agreement-clause-${clauseKey}`}>
                                                    {spec?.title ?? clauseKey}
                                                    {values && <span className="text-ink-primary"> — {values}</span>}
                                                    <CredentialVerifyButton clauseKey={clauseKey} data={data} />
                                                    {fillable && (
                                                        <div className="mt-1 mb-2 ml-3 space-y-2">
                                                            {/* The row's buyer field complement — the
                                                                SAME list the place-order gate checks
                                                                (`buyerAuthoredFields`), so no required
                                                                term can be demanded without a control
                                                                on screen. */}
                                                            {fields.map((field) => {
                                                                const inputFormat = resolveInputFormat(field, specFields, clauseFills[group.key]?.[clauseKey]);
                                                                return (
                                                                <FieldControl
                                                                    key={field.name}
                                                                    field={field.type === "enum"
                                                                        ? { ...field, values: heldValues.offered(clauseKey, field.name, field.values) }
                                                                        : field}
                                                                    value={clauseFills[group.key]?.[clauseKey]?.[field.name]}
                                                                    onChange={(v) => setClauseFill(group.key, clauseKey, field.name, v)}
                                                                    testId={`checkout-field-${group.key}-${clauseKey}-${field.name}`}
                                                                    hideLabel={field.name.toLowerCase() === (spec?.title ?? "").toLowerCase()}
                                                                    resolvedFormat={inputFormat}
                                                                    siblingFormatSource={isSiblingFormatSource(field, specFields)}
                                                                    presets={inputFormat ? formatPresets[inputFormat] : undefined}
                                                                />
                                                                );
                                                            })}
                                                        </div>
                                                    )}
                                                </li>
                                                );
                                            })}
                                        </ul>
                                    </div>
                                ))}
                                {/* What is still owed, named the way the buyer
                                    reads it — the validator's own required-ness,
                                    before the wallet opens instead of after. */}
                                {clauseSpecsLoaded && missingFills.length > 0 && (
                                    <p className="text-xs text-warning-fg" data-testid="checkout-missing-fills">
                                        {stillToFill(agreementGroups.length > 1
                                            ? missingFills
                                            : missingFills.map(({ clauseTitle, fieldLabel }) => ({ clauseTitle, fieldLabel })))}
                                    </p>
                                )}
                                <p className="text-[11px] text-ink-muted">
                                    Placing the order signs {agreementGroups.length > 1 ? "these agreements" : "this agreement"} and locks your bond.
                                </p>
                            </div>
                        )}

                        {/* Which bound process design to order from — shown only when the
                            seller offers more than one. The options + labels come
                            from the process designs themselves; the checkout hardcodes
                            no modality. */}
                        {refusedDesigns.map((refused) => (
                            <ProcessDesignRefusedNotice key={refused.processDesignHash} {...refused} testId="checkout-design-refused" />
                        ))}
                        {processDesignOptions.length === 1 && (
                            <div>
                                <p className="text-xs font-semibold text-ink-muted mb-1">Method</p>
                                <p
                                    className="text-sm text-ink-primary"
                                    data-testid="method-static"
                                    data-method={processDesignOptions[0].slug}
                                >
                                    {processDesignOptions[0].name}
                                </p>
                            </div>
                        )}
                        {processDesignOptions.length > 1 && (
                            <div>
                                <label
                                    htmlFor="method-select"
                                    className="text-xs font-semibold text-ink-muted mb-1 block"
                                >
                                    Method
                                </label>
                                <Select
                                    id="method-select"
                                    value={selectedSlug ?? ""}
                                    onChange={(e) =>
                                        setSelectedSlug(e.target.value === "" ? undefined : e.target.value)
                                    }
                                    className="rounded focus-visible:border-transparent"
                                    data-testid="select-method"
                                >
                                    <option value="" data-testid="option-method-unset">
                                        Select one
                                    </option>
                                    {processDesignOptions.map((opt) => (
                                        <option key={opt.slug} value={opt.slug} data-testid={`option-method-${opt.slug}`}>
                                            {opt.name}
                                        </option>
                                    ))}
                                </Select>
                            </div>
                        )}

                        {/* Buyer-assigned: the catalog leaves the sub-order
                            unbound — the buyer chooses the co-seller here,
                            priced from that seller's own catalog.
                            Checkout-phase data, like the cart. The dispatch
                            race below fills the SAME derived absence by racing
                            the market instead — race vs manual pick is
                            checkout-time buyer behavior, never stored. */}
                        {buyerChoosesCoSeller && (
                            <>
                                {!raceOutcome && pickedProcessDesign && (
                                    <SellerCatalogPicker
                                        processDesignHash={designHashOf(pickedProcessDesign)}
                                        onSelect={setSellerSelection}
                                    />
                                )}
                                <DispatchRacePanel
                                    race={raceWithFreshDraws}
                                    onStart={handleRaceStart}
                                    attemptInFlight={placingOrder}
                                    tokenSymbol={tokenSymbol}
                                    decimals={tokenDecimals}
                                />
                            </>
                        )}

                        {/* Swap-funded bond leg: shown when the buyer's balance
                            in the process token can't cover the locked total
                            and the seller accepts other tokens the coordinator
                            can swap from. */}
                        {hasInsufficientBalance && fundingCandidates.length > 0 && buyer && (
                            <SwapFundingPanel
                                {...fundingPanelProps(swapFunding, buyerMargin, raceDeadlineStands)}
                                party={buyer}
                                tokenSymbol={tokenSymbol}
                                shortfall={buyerShortfall}
                            />
                        )}
                        {swapFunding.authorizeFailed && <FundingAuthorizeFailedLine refusal={swapFunding.authorizeRefusal} />}

                        {/* A declared composition this frontend does not
                            perform: one line per clause, and no input. */}
                        {unperformedCompositions.map((c) => (
                            <p key={c.clauseKey} className="text-xs text-ink-muted" data-testid="checkout-composition-not-performed">
                                {c.title} declares the {c.interface} interface, which this frontend does not perform; the order is placed without it.
                            </p>
                        ))}

                        {/* One wallet on both sides of an order: said before
                            the first wallet prompt, which the button opens. */}
                        {buyerSellsAnOrder && <OneWalletBothSidesNote testId="checkout-one-wallet-both-sides" />}

                        {/* The path: the paths every named seller accepts,
                            the batch path only with a relay in use the
                            buyer's wallet can pay. A read in
                            flight is a loading line; a failed read leaves the
                            place empty; present and empty is the refusal. */}
                        {pickedProcessDesign && pathsOffered.status !== "absent" && pathsOffered.status !== "failed" && (
                            <div className="space-y-1 text-xs text-ink-body" data-testid="checkout-path-choice">
                                {pathsOffered.status === "pending" && (
                                    <p className="text-ink-muted" data-testid="checkout-path-reading">Reading the paths the sellers accept…</p>
                                )}
                                {pathsOffered.status === "present" && pathsOffered.value.length === 0 && (
                                    <p data-testid="checkout-path-none">{NO_SHARED_PATH}</p>
                                )}
                                {pathsOffered.status === "present" && pathsOffered.value.length > 1 && pathsOffered.value.map((p) => (
                                    <ChoiceRow
                                        key={p}
                                        type="radio"
                                        name="checkout-path"
                                        checked={orderPath === p}
                                        onChange={() => setPathPick(p)}
                                        testId={`checkout-path-option-${p}`}
                                        className="mr-4 inline-flex items-center gap-1"
                                        plain
                                    >
                                        {p === "direct" ? "Direct path (FigaroCore)" : "Batch path (through a relay)"}
                                    </ChoiceRow>
                                ))}
                                {batchPossible && checkoutRelay && (batchPayable.status === "failed" || (batchPayable.status === "present" && !batchPayable.value)) && (
                                    <p data-testid="checkout-path-batch-unpayable">
                                        {batchPayable.status === "failed"
                                            ? "The relay gave no terms this page can use, so the batch path is not offered."
                                            : "Your wallet does not offer the ETH allowance a relay's operator needs, so the batch path is not offered."}
                                    </p>
                                )}
                                {orderPath === "direct" && (
                                    <p data-testid="checkout-path-direct">This order is signed for FigaroCore at {CONTRACTS.core}, and your bond is approved to it.</p>
                                )}
                                {orderPath === "batch" && (
                                    <p data-testid="checkout-path-batch">
                                        This order is signed for the batch verifier at {CONTRACTS.batchVerifier}, and your bond is approved to it. The seller sends the signed order to a relay; the verifier pulls both bonds when a batch carries the order.
                                    </p>
                                )}
                            </div>
                        )}
                        {/* The relay setting, wherever a relay is needed: here,
                            when every named seller accepts the batch path. */}
                        {pickedProcessDesign && batchPossible && (
                            <RelayPanel
                                relays={checkoutRelays}
                                testIdPrefix="checkout"
                            />
                        )}

                        {/* The acts of the order, the one the flow is in
                            marked: derived from the flow's state, stored
                            nowhere (`buyerCheckoutStrip`). */}
                        {processDesignOptions.length > 0 && (() => {
                            const strip = buyerCheckoutStrip(commitStep, isApproving);
                            return <StepIndicator steps={strip.steps} currentStepId={strip.current} label="Order progress" testId="checkout-step-strip" />;
                        })()}

                        {/* What the token's own contract can do to the bond,
                            before the buyer's signature: read-only, keyed on
                            the token picked above, probed with the bond the
                            lead order pulls at commit. It blocks nothing. */}
                        <TokenContractPanel
                            token={token}
                            holder={buyer as `0x${string}` | undefined}
                            amount={buyerBonds?.[0]}
                            path={orderPath}
                            testId="checkout-token-contract"
                        />

                        <CheckoutSigningNote />

                        {chainId !== DEVNET_CHAIN_ID && deploymentFp && (
                            <p className="text-xs text-ink-muted" data-testid="checkout-deployment-fingerprint">
                                You can also check the contract addresses this site was built with before you send it: they fingerprint to <span className="font-mono break-all">sha256:{deploymentFp}</span>, which must match the canonical deployment record.{" "}
                                <a href="/docs/protocol/contracts/#canonical-deployments" className={BODY_LINK}>
                                    How &rarr;
                                </a>
                            </p>
                        )}

                        {/* Why the order cannot be placed, beside the button
                            it holds: each refusal the checkout walk would
                            make, in the sentence the buyer already reads. */}
                        {checkoutRefusals.length > 0 && (
                            <p className="text-xs text-error-fg" data-testid="checkout-refusals">
                                {checkoutRefusals.join(" ")}
                            </p>
                        )}

                        {/* The order is placed against a bound process design: with
                            none bound there is nothing to order, so the
                            button's place is empty. */}
                        {processDesignOptions.length > 0 && (
                        <Button
                            onClick={handlePlaceOrder}
                            disabled={
                                isApproving
                                || placingOrder
                                || cartItems.length === 0
                                || !orderReady
                                || !termsReady
                                || checkoutRefusals.length > 0
                                || fundingBlocksTheAct(buyerFunding)
                                || marginHeld
                                || !orderPath
                            }
                            data-testid="btn-place-order"
                            className="w-full"
                        >
                            {!buyer
                                ? "Connect wallet to order"
                                : isApproving
                                    ? "Approving payment…"
                                    : placingOrder
                                        ? "Placing order…"
                                        : fundingActLabel(buyerFunding, marginHeld)
                                        ?? (!token
                                            ? "Seller hasn't set a denomination"
                                            : checkoutRefusals.length > 0
                                                ? "This order cannot be placed"
                                            : !orderReady
                                                ? "Select an option to order"
                                                : !clauseSpecsLoaded
                                                    ? (clauseSpecsFailed ? "Place order" : "Reading the agreement terms…")
                                                    : missingFills.length > 0
                                                        ? "Fill the required terms above"
                                                        : "Place order")}
                        </Button>
                        )}

                        {/* Placing the order sends one transaction only when
                            the bond's allowance is short: the approval of the
                            bond to the path's contract. Its gas cost shows
                            beside the button before the click. The signatures
                            that follow send nothing, and on the batch path the
                            relay's batch carries the commit. */}
                        {processDesignOptions.length > 0 && lockedTotal !== null && orderPath && !isApproving && !placingOrder
                            && needsApproval(lockedTotal) && (
                            <GasCostLine call={approveCall(lockedTotal)} testId="checkout-approval-gas-cost" />
                        )}

                        {(checkoutError || commitError) && (
                            <p className="text-sm text-error-fg" data-testid="seller-checkout-error">
                                {checkoutError ?? commitError}
                            </p>
                        )}

                        {agentDelivery && (
                            <p
                                className={agentDelivery.kind === "failed" ? "text-sm text-warning-fg" : "text-sm text-ink-body"}
                                data-testid="checkout-agent-delivery"
                                data-kind={agentDelivery.kind}
                            >
                                {agentDelivery.line}
                            </p>
                        )}

                        {(Object.keys(NOT_SENT_LINES) as NotSentReason[]).map((reason) => {
                            const n = notSentSubOrders[reason] ?? 0;
                            if (n === 0) return null;
                            return (
                                <p key={reason} className="text-sm text-warning-fg" data-testid={NOT_SENT_LINES[reason].testId}>
                                    {n === 1 ? "One sub-order was" : `${n} sub-orders were`} signed and not sent: {NOT_SENT_LINES[reason].why}
                                    {" "}Your Orders page lists {n === 1 ? "it" : "them"} under &ldquo;Signed, not yet sent&rdquo;; {NOT_SENT_LINES[reason].next}
                                </p>
                            );
                        })}

                        {commitStep === "awaiting-seller" && payload && (
                            <div className="pt-2" data-testid="buyer-share-panel">
                                <CommitmentSharePanel
                                    payload={payload}
                                    step={commitStep}
                                    tokenDecimals={tokenDecimals}
                                />
                            </div>
                        )}
                    </>
                )}
            </section>
        </div>
    );
}
