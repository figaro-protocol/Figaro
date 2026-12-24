/**
 * booking-window.devnet.spec.ts
 *
 * BOOKING-WINDOW RATE PRICING — a contributor prices per HOUR and the payment
 * the buyer signs derives at checkout from the order's OWN committed time
 * window: rate × ceil(windowEnd − windowStart in hours). The quantity source
 * is `booking-window` (the time dual of `order-geodistance`), so the whole
 * figure is derivable and replayable from the agreement alone — no oracle, no
 * reference back to the mutable catalog. The window is committed through the
 * `figaro-schedule` clause, filled at checkout via the iso-datetime picker.
 *
 * Self-contained (permissionless-clause discipline, mirroring rate-pricing):
 * the spec authors its own 2-order assembly (a fixed lead + a booked hourly
 * sub-order carrying figaro-schedule), onboards its own lead + hourly provider
 * THROUGH the wizard (the rate lives in the member's CATALOG — pricing-policy
 * / rate-unit / rate-source), binds + designates through seller-edit, and
 * checks out as the buyer. Discovered from chain + IPFS by SHAPE; idempotent.
 *
 * Scope: through the buyer's SIGN + relay (the payment the buyer signs is the
 * deliverable) — the accept/resolve/audit legs run the same machinery
 * assembly-chain and local-commerce already certify.
 */
import { test } from './devnet-multi-test';
import { mnemonicToAccount } from 'viem/accounts';
import { formatEther, parseEther, type Hex } from 'viem';
import {
    discoverAnchoredAssemblies, keyOf, primeRegisteredClauseSpecs, DELIVERY_DEVICE, checkoutField, expectRelayedOrder,
} from './devnet-helpers';
import { ANVIL_ACCOUNTS, ANVIL_MNEMONIC } from '../anvilAccounts';
import { signRatePricedOrder } from './devnet-steps';


// Fresh wallets (anvil --accounts 22): a buyer no other spec uses (13), and two
// sellers past the range every other spec occupies (20, 21).
const BUYER = ANVIL_ACCOUNTS[13] as Hex;
const LEAD = mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 20 }).address as Hex;
const PROVIDER = mnemonicToAccount(ANVIL_MNEMONIC, { addressIndex: 21 }).address as Hex;

let PROCESS_CLAUSE: Hex; // the ladder the binding keys on
let SCHEDULE_CLAUSE: Hex;
test.beforeAll(async () => {
    // Clause KEYS, located by the names their specs carry over the specs the
    // chain registered — never a hardcoded key.
    await primeRegisteredClauseSpecs();
    PROCESS_CLAUSE = keyOf('figaro-merchant-process');
    SCHEDULE_CLAUSE = keyOf('figaro-schedule');
});

// The booked window — the buyer's checkout fills (assemblies arrive value-free).
// datetime-local wall-clock (UTC); DatetimeFieldInput stores ISO 8601 UTC.
// 09:00 → 12:30 = 3.5 h → billed 4 started hours.
const WINDOW_START = '2026-07-22T09:00';
const WINDOW_END = '2026-07-22T12:30';
const HOURS = 3.5;
const BILLED_HOURS = Math.max(1, Math.ceil(HOURS));

// The provider's published rate: 0.5 per started hour.
const RATE = '0.5';
const EXPECTED_SUB_PAYMENT = parseEther(RATE) * BigInt(BILLED_HOURS);
const EXPECTED_TOTAL = parseEther('1') + EXPECTED_SUB_PAYMENT; // fixed lead 1 + booked session


/** This scenario's assembly, recognized on-chain by SHAPE: exactly two orders,
 *  the sub-order carrying the process ladder AND figaro-schedule (the schedule
 *  clause is unique to this assembly — no seeded assembly composes it). */
async function findBookingAssembly(): Promise<string | undefined> {
    const assemblies = await discoverAnchoredAssemblies();
    return assemblies.find((t) => {
        if (t.agreements.length !== 2) return false;
        const keysets = t.agreements.map((o) => Object.keys(o.clauses ?? {}));
        const sub = keysets.find((k) => k.includes(PROCESS_CLAUSE) && k.includes(SCHEDULE_CLAUSE));
        const root = keysets.find((k) => !k.includes(SCHEDULE_CLAUSE));
        return !!sub && sub.length === 3 && !!root && root.length === 1;
    })?.slug;
}

test.describe('BOOKING-WINDOW PRICING — a contributor prices per started hour of the committed window (devnet)', () => {
    test.setTimeout(420_000);

    test('the payment the buyer signs = rate × ceil(window hours), derived and shown at checkout', async ({ page }) => {

        // ── AUTHOR (idempotent): a root order + a drawn sub-order carrying the
        //    process ladder + figaro-schedule (the window the rate derives from
        //    is the buyer's checkout fill; the clause is SELECTED here).
        //    ONBOARD (idempotent): the lead (fixed price) binds + designates the
        //    provider; the provider (RATE item, booking-window source) binds.
        //    CHECKOUT: the buyer orders from the lead. The booked leg derives
        //    LIVE: rate × ceil(hours between the committed window bounds).
        //    SIGN: the buyer signs both orders and relays — the signed sub-order
        //    carries EXACTLY the derived figure (one resolveSubOrderPricing call
        //    priced display and commit); out-of-band, the booked sub-order
        //    relayed to the provider carries exactly the derived payment, under
        //    the buyer's signature. ──
        await signRatePricedOrder(page, {
            buyer: BUYER,
            findDesign: findBookingAssembly,
            clauses: [PROCESS_CLAUSE, SCHEDULE_CLAUSE],
            designText: {
                name: 'Booked hourly session',
                summary: 'A lead order plus one booked leg priced per started hour of its committed window.',
                description: 'Booking-window scenario: the provider lists a per-hour rate; checkout derives the payment from the hours between the committed window bounds.',
            },
            lead: {
                wallet: LEAD,
                name: 'Booking Test Group',
                specialty: 'test intake',
                geohash: DELIVERY_DEVICE.destination,
                product: { name: 'Intake', price: '1' },
            },
            provider: {
                wallet: PROVIDER,
                name: 'Booking Test Consultancy',
                specialty: 'test consultancy',
                geohash: DELIVERY_DEVICE.destination,
                product: { name: 'Consultation', price: RATE, rate: { unit: 'hour', source: 'booking-window' } },
            },
            // The buyer authors the committed window HERE (via the iso-datetime
            // picker, follow-up 1); the rate derivation prices from these fills.
            fill: async () => {
                await checkoutField(page, SCHEDULE_CLAUSE, 'windowStart').fill(WINDOW_START);
                await checkoutField(page, SCHEDULE_CLAUSE, 'windowEnd').fill(WINDOW_END);
            },
            // The derivation line: raw hours → billed per started hour × the rate.
            billed: BILLED_HOURS,
            // The kit total = lead 1 + rate × ceil(hours), to the wei.
            total: EXPECTED_TOTAL,
            messages: {
                designFound: 'the published booking assembly is discoverable by shape',
                leadBound: "the lead's pinned profile carries the binding + provider designation",
                providerBound: "the provider's pinned profile carries the binding",
                rateOnPage: "the provider's item displays as a rate per hour",
                billed: `billed ${BILLED_HOURS} started hours`,
                total: 'total = fixed lead + derived session',
            },
        });
        // Out of band: the order relayed to the provider carries exactly the derived payment, under the buyer's signature.
        await expectRelayedOrder(page, { buyer: BUYER, seller: PROVIDER, payment: EXPECTED_SUB_PAYMENT });

        test.info().annotations.push({
            type: 'booking-window',
            description: `hours=${HOURS} billed=${BILLED_HOURS} rate=${RATE} subPayment=${formatEther(EXPECTED_SUB_PAYMENT)} total=${formatEther(EXPECTED_TOTAL)}`,
        });
    });
});
