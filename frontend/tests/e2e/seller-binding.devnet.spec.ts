/**
 * seller-binding.devnet.spec.ts
 *
 * A seller accepts only orders under a process design its own profile binds.
 * Every process instantiates a process design: the order's agreement names it in
 * its provenance leaf, and the seller's accept reads the seller's OWN profile
 * (MembersRegistry → metadataURI → IPFS) when it acts — never a value the
 * order carries — and refuses an order under a process design the profile does not
 * bind, naming that process design by its derived slug and its full composition
 * hash, before any signature.
 *
 * The seller is a registered member adopted by ADDRESS from the chain (its
 * profile binds a reference process design); the buyer hands it an order, signed
 * out of band, under another anchored process design — one the seller's profile, read
 * out of band here, does not bind. The seller opens `/sign`, reviews the
 * order and reads the refusal on the screen: the page asks for no bond approval
 * and offers no counter-signature, and no confirm opens. Out of band from the chain: no new OrderCommitted for the buyer and
 * no token moved.
 */
import { test, expect } from './devnet-multi-test';
import { type Hex } from 'viem';
import { privateKeyToAccount } from 'viem/accounts';
import {
    deriveProcessDesignSlug,
} from '@figaro-protocol/sdk';
import {
    discoverAnchoredProcessDesigns, discoverMembers, isBindingOf, primeRegisteredClauseSpecs, readLocalDeploymentConfig,
} from './devnet-helpers';
import { ANVIL_ACCOUNTS, ANVIL_KEYS } from '../anvilAccounts';
import { committedOrders, tokenAllowance, outOfBandRootOrder, signedOrderPayload, pasteOnSign, tradeBalances } from './devnet-steps';

// anvil[0] signs as the buyer out of band.
const BUYER = privateKeyToAccount(ANVIL_KEYS[0] as Hex);

test.describe('a seller refuses an order under a process design it has not bound (devnet)', () => {
    test.setTimeout(240_000);

    test('/sign review → the refusal names the process design before any approval; nothing commits', async ({ page }) => {
        const config = readLocalDeploymentConfig();
        const core = config.figaroCore as Hex;
        const token = config.tokenAddress as Hex;
        const committedForBuyer = async () => (await committedOrders(BUYER.address)).length;
        const sellerAllowance = () => tokenAllowance(token, SELLER, core);

        await primeRegisteredClauseSpecs();
        const anchored = await discoverAnchoredProcessDesigns();

        // The seller: a registered, anvil-held member whose profile binds an
        // anchored process design — discovered from the chain, adopted by address.
        // The order: an anchored single-order process design its profile does NOT
        // bind, read out of band.
        const anvil = new Set(ANVIL_ACCOUNTS.map((a) => a.toLowerCase()));
        const members = (await discoverMembers()).filter((m) =>
            anvil.has(m.address.toLowerCase()) && m.address.toLowerCase() !== BUYER.address.toLowerCase()
            && m.processDesignBindings.some((b) => anchored.some((a) => isBindingOf(b, a.processDesignHash))));
        let pair: { seller: Hex; notBound: (typeof anchored)[number] } | undefined;
        for (const m of members) {
            const notBound = anchored.find((a) => a.agreements.length === 1
                && !m.processDesignBindings.some((b) => isBindingOf(b, a.processDesignHash)));
            if (notBound) { pair = { seller: m.address, notBound }; break; }
        }
        expect(pair, 'a registered seller and an anchored single-order process design its profile does not bind').toBeDefined();
        const SELLER = pair!.seller;
        const { notBound } = pair!;

        // The buyer's order under that process design, built through the SDK's
        // process design walk with its line items filled, signed out of band.
        const order = await outOfBandRootOrder(notBound.hydrated, BUYER.address, SELLER, {
            itemId: 'seller-binding', name: 'Under a process design the seller has not bound',
        });
        expect(order.agreement.provenance?.processDesignHash, 'the order names the process design in its provenance leaf')
            .toBe(notBound.processDesignHash);
        const payload = await signedOrderPayload(order, BUYER);

        const committedBefore = await committedForBuyer();
        const [balances, allowanceBefore] = await Promise.all([tradeBalances(BUYER.address, SELLER), sellerAllowance()]);

        // ── The seller reviews the order on /sign. ──
        await pasteOnSign(page, SELLER, payload);
        await expect(page.getByTestId('agreement-review').or(page.getByTestId('sign-agreement-verified')).first(),
            'the order is up for review').toBeVisible({ timeout: 60000 });
        // ── The reaction: the review refuses, naming the process design by slug
        // and hash, before any approval; no counter-signature is offered. ──
        const refusal = page.getByTestId('sign-binding-refused');
        await expect(refusal, 'the review refuses the order').toContainText('has not bound process design', { timeout: 60000 });
        await expect(refusal).toContainText(deriveProcessDesignSlug(notBound.processDesignHash));
        await expect(refusal).toContainText(notBound.processDesignHash);
        await expect(page.getByRole('button', { name: /Authorize Payment/ }), 'no bond approval is asked for').toHaveCount(0);
        await expect(page.getByTestId('btn-counter-sign'), 'no counter-signature is offered').toHaveCount(0);
        await expect(page.getByTestId('agreement-preview-modal'), 'no confirm opens: nothing reaches a signature').toHaveCount(0);

        // ── Out of band: no order committed, no token moved. ──
        expect(await committedForBuyer(), 'no OrderCommitted for the buyer').toBe(committedBefore);
        await balances.expectUnmoved();
        expect(await sellerAllowance(), 'the seller approved nothing for the refused order').toBe(allowanceBefore);
    });
});
