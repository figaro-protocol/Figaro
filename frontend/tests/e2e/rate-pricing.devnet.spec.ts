/**
 * rate-pricing.devnet.spec.ts
 *
 * RATE-BASED PRICING (T6's last rung) — a contributor prices by RATE and the
 * payment the buyer signs derives at checkout: rate × the quantity resolved
 * from the order's OWN committed data. The quantity source here is
 * `order-geodistance` — the great-circle distance between the sub-order's
 * committed geolocation endpoints (authored on the designer canvas), billed
 * per STARTED km — so the whole figure is derivable and replayable from the
 * agreement alone, no oracle and no reference back to the mutable catalog.
 *
 * Self-contained (permissionless-clause discipline): the spec authors its own
 * 2-order assembly, onboards its own lead + rate-priced hauler THROUGH the
 * wizard (driving the pricing-policy UI), binds + designates in the same
 * wizard, and checks out as the buyer. It stops at the buyer's signature:
 * the relayed order is read out of band, and nothing is committed. Everything discovered from
 * chain + IPFS by SHAPE; idempotent (content-addressed assembly,
 * conformance-checked bindings). No seeded state consumed.
 *
 * Scope: through the buyer's SIGN + relay (the payment the buyer signs is
 * the deliverable). The accept/resolve/audit legs run the same machinery
 * assembly-chain and local-commerce already certify.
 */
import { test } from './devnet-multi-test';
import { mnemonicToAccount } from 'viem/accounts';
import { formatEther, parseEther, type Hex } from 'viem';
import {
    discoverAnchoredAssemblies, keyOf, primeRegisteredClauseSpecs, DELIVERY_DEVICE, checkoutField, expectRelayedOrder,
} from './devnet-helpers';
import { ANVIL_ACCOUNTS, ANVIL_MNEMONIC } from '../anvilAccounts';
import { geohashCentroidDistanceKm } from '@figaro-protocol/sdk/derive';
import { signRatePricedOrder } from './devnet-steps';


// anvil[3] — the buyer. Other specs use it too (a buyer in swap-funded-checkout,
// a member that leaves in member-withdraw); buying needs no member profile.
const BUYER = ANVIL_ACCOUNTS[3] as Hex;
// anvil[39] and anvil[40] — the two sellers, dedicated to this spec: each holds
// a member profile this spec writes, and a wallet another spec also registered
// would have its profile replaced by whichever spec ran last.
const LEAD = mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 39 }).address as Hex;
const HAULER = mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 40 }).address as Hex;

let PROCESS_CLAUSE: Hex; // the transfer-ladder the binding keys on
let GEO_CLAUSE: Hex;
test.beforeAll(async () => {
    // Clause KEYS, located by the names their specs carry over the specs the
    // chain registered — never a hardcoded key.
    await primeRegisteredClauseSpecs();
    PROCESS_CLAUSE = keyOf('figaro-courier-process');
    GEO_CLAUSE = keyOf('figaro-geolocation');
});

// The committed endpoints — design-time values on the canvas. SF → Berkeley-ish,
// far enough apart that ceil(km) is a real multi-unit bill.
const ORIGIN_GEOHASH = DELIVERY_DEVICE.destination;
const DESTINATION_GEOHASH = '9q9p1d';

// The hauler's published rate: 0.01 per started km.
const RATE = '0.01';

// The expected derivation, computed with the SAME SDK geo math the runtime
// uses (the SDK's own tests pin the haversine/decode correctness; this spec
// pins that checkout actually derives payment = rate × ceil(km) from it).
const KM = geohashCentroidDistanceKm(ORIGIN_GEOHASH, DESTINATION_GEOHASH);
const BILLED_KM = Math.max(1, Math.ceil(KM));
const EXPECTED_SUB_PAYMENT = parseEther(RATE) * BigInt(BILLED_KM);
const EXPECTED_TOTAL = parseEther('1') + EXPECTED_SUB_PAYMENT; // lead item 1 + hauled leg


/** This scenario's assembly, recognized on-chain by SHAPE: exactly two
 *  orders, the sub-order carrying the process ladder AND geolocation with
 *  exactly these committed endpoints (content-addressing makes re-runs land
 *  on the same slug). */
async function findRateAssembly(): Promise<string | undefined> {
    const assemblies = await discoverAnchoredAssemblies();
    // Discovery is STRUCTURAL (assemblies are value-free by
    // construction — the geohashes are the buyer's checkout fills, so no
    // anchored value can identify the assembly). The rate shape: a two-node
    // chain whose hauled leg composes process + geo and NOTHING else beyond
    // the commerce clause its agreement names (the delivery assembly's courier leg also
    // carries handoff + proximity → 5 keys, and its root carries merchant +
    // modalities → 3 keys; this shape is 3 and 1).
    return assemblies.find((t) => {
        if (t.agreements.length !== 2) return false;
        const keysets = t.agreements.map((o) => Object.keys(o.clauses ?? {}));
        const sub = keysets.find((k) => k.includes(PROCESS_CLAUSE) && k.includes(GEO_CLAUSE));
        const root = keysets.find((k) => !k.includes(PROCESS_CLAUSE));
        return !!sub && sub.length === 3 && !!root && root.length === 1;
    })?.slug;
}

test.describe('RATE PRICING — a contributor prices per started km of the committed leg (devnet)', () => {
    test.setTimeout(420_000);

    test('the payment the buyer signs = rate × ceil(geodistance), derived and shown at checkout', async ({ page }) => {

        // ── AUTHOR (idempotent): the 2-order composition — a root order and a
        //    drawn sub-order carrying the process ladder + the committed
        //    endpoints the rate will derive from.
        //    ONBOARD (idempotent): the lead (fixed price) binds + designates
        //    the hauler; the hauler (RATE item, entered through the wizard's
        //    pricing-policy fields) binds the assembly it hauls for.
        //    CHECKOUT: the buyer orders from the lead. The P&L derives the
        //    hauled leg LIVE: rate × ceil(km between the committed endpoints),
        //    shown before anything is signed.
        //    SIGN: the buyer signs both orders through the standard gate and
        //    relays — the signed sub-order carries EXACTLY the derived figure
        //    (the same resolveSubOrderPricing call priced display and commit);
        //    out-of-band, the hauled sub-order relayed to the hauler carries
        //    exactly the derived payment, under the buyer's signature. ──
        await signRatePricedOrder(page, {
            buyer: BUYER,
            findDesign: findRateAssembly,
            clauses: [PROCESS_CLAUSE, GEO_CLAUSE],
            designText: {
                name: 'Rate-priced haul',
                summary: 'A lead order plus one hauled leg priced per started km of its committed endpoints.',
                description: 'Rate-pricing scenario: the hauler lists a per-km rate; checkout derives the payment from the geodistance between the committed origin and destination.',
            },
            lead: {
                wallet: LEAD,
                name: 'Rate Test Provisions',
                specialty: 'test provisions',
                geohash: ORIGIN_GEOHASH,
                product: { name: 'Crate of provisions', price: '1' },
            },
            provider: {
                wallet: HAULER,
                name: 'Rate Test Haulage',
                specialty: 'test haulage',
                geohash: ORIGIN_GEOHASH,
                product: { name: 'Haul', price: RATE, rate: { unit: 'km', source: 'order-geodistance' } },
            },
            // The buyer authors the committed endpoints HERE (assemblies arrive
            // value-free); the rate derivation prices from these fills.
            fill: async () => {
                await checkoutField(page, GEO_CLAUSE, 'origin').fill(ORIGIN_GEOHASH);
                await checkoutField(page, GEO_CLAUSE, 'destination').fill(DESTINATION_GEOHASH);
            },
            // The derivation line: raw km → billed per started km × the rate.
            billed: BILLED_KM,
            // The kit total = lead 1 + rate × ceil(km), to the wei.
            total: EXPECTED_TOTAL,
            messages: {
                designFound: 'the published rate assembly is discoverable by shape',
                leadBound: "the lead's pinned profile carries the binding + hauler designation",
                providerBound: "the hauler's pinned profile carries the binding",
                rateOnPage: "the hauler's item displays as a rate per unit",
                billed: `billed ${BILLED_KM} started km`,
                total: 'total = fixed lead + derived haul',
            },
        });
        // Out of band: the order relayed to the provider carries exactly the derived payment, under the buyer's signature.
        await expectRelayedOrder(page, { buyer: BUYER, seller: HAULER, payment: EXPECTED_SUB_PAYMENT });

        test.info().annotations.push({
            type: 'rate-derivation',
            description: `km=${KM.toFixed(3)} billed=${BILLED_KM} rate=${RATE} subPayment=${formatEther(EXPECTED_SUB_PAYMENT)} total=${formatEther(EXPECTED_TOTAL)}`,
        });
    });
});
