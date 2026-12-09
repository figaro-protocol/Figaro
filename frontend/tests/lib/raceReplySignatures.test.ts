/**
 * The reply-key signatures a race asks of the buyer's wallet, tested where
 * they are counted (`countReplySignatures`, `frontend/lib/checkout/dispatchRace.ts`):
 * the page states the count before the wallet asks the first, so a count
 * that differs from what the signing code asks is a signature the buyer was
 * not told of, or one it was told of and never asked.
 *
 * Mutations caught: removing the `signsReplyKey` guard (a buyer whose
 * published key this browser keeps is counted signatures it is never
 * asked); counting a seller whose profile read failed or found no key (its
 * draft is not sent, and carries no reply key); dropping the signature an
 * agent winner's confirmation asks in a race whose drafts go out in their
 * public form (the whole order goes to its endpoint under a new reply key).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { generateOrderKeypair } from "@figaro-protocol/sdk/handoff";

vi.mock("@/lib/core/contracts", async (importOriginal) =>
    (await import("../support/contractsMock")).contractsMock(await importOriginal<typeof import("@/lib/core/contracts")>(), { core: "0x00000000000000000000000000000000000000c0" }));

import { countReplySignatures } from "@/lib/checkout/dispatchRace";
import { keepSealingKey } from "@/lib/core/witnessContent";
import type { SealingKeyReader } from "@/lib/data/handoff/sealedOrders";
import type { NetworkRead } from "@/lib/shared/networkRead";
import { MEMBER_ACCOUNTS, signedKeyFor } from "../support/signedSealingKey";

const BUYER = MEMBER_ACCOUNTS[0]!.address.toLowerCase();
const holder = { address: BUYER, chainId: 31337 };
const sellerKey = generateOrderKeypair().publicKeyHex;
const buyerKey = generateOrderKeypair();

const CHANNEL_KEYED = { address: MEMBER_ACCOUNTS[1]!.address.toLowerCase() };
const AGENT_KEYED = { address: MEMBER_ACCOUNTS[2]!.address.toLowerCase(), endpoint: "https://agent.example/offer" };
const CHANNEL_NO_KEY = { address: "0x00000000000000000000000000000000000000a3" };
const CHANNEL_READ_FAILED = { address: "0x00000000000000000000000000000000000000a4" };
const AGENT_READ_FAILED = { address: "0x00000000000000000000000000000000000000a5", endpoint: "https://agent.example/other" };
const DRAFTS = [CHANNEL_KEYED, AGENT_KEYED, CHANNEL_NO_KEY, CHANNEL_READ_FAILED, AGENT_READ_FAILED];

/** Each read as the member's profile carries it: a present key is signed by
 *  the member's own wallet. */
function reader(buyerRead: NetworkRead<string>): SealingKeyReader {
    const reads: Record<string, NetworkRead<string>> = {
        [BUYER]: buyerRead,
        [CHANNEL_KEYED.address]: { status: "present", value: sellerKey },
        [AGENT_KEYED.address]: { status: "present", value: sellerKey },
        [CHANNEL_NO_KEY.address]: { status: "absent" },
        [CHANNEL_READ_FAILED.address]: { status: "failed" },
        [AGENT_READ_FAILED.address]: { status: "failed" },
    };
    return async (member) => {
        const read = reads[member.toLowerCase()] ?? { status: "failed" };
        return read.status === "present" ? { status: "present", value: await signedKeyFor(member, read.value) } : read;
    };
}

beforeEach(() => localStorage.clear());

describe("countReplySignatures", () => {
    it("a buyer whose profile publishes no key: one signature for each keyed seller, none for a seller with no key or a failed read", async () => {
        const { count, channelKeyed } = await countReplySignatures(holder, DRAFTS, reader({ status: "absent" }));
        expect(count).toEqual({ beforeRace: 1, duringRace: 1, atConfirmation: 0, atDelivery: 1 });
        expect(channelKeyed).toEqual([CHANNEL_KEYED]);
    });

    it("a buyer whose own profile read failed still signs a reply key into each keyed draft", async () => {
        const { count } = await countReplySignatures(holder, DRAFTS, reader({ status: "failed" }));
        expect(count).toEqual({ beforeRace: 1, duringRace: 1, atConfirmation: 0, atDelivery: 1 });
    });

    it("a buyer whose profile publishes a key this browser keeps signs nothing", async () => {
        keepSealingKey(holder, { publicKeyHex: buyerKey.publicKeyHex, privateKeyHex: buyerKey.privateKeyHex });
        const { count, channelKeyed } = await countReplySignatures(holder, DRAFTS, reader({ status: "present", value: buyerKey.publicKeyHex }));
        expect(count).toEqual({ beforeRace: 0, duringRace: 0, atConfirmation: 0, atDelivery: 0 });
        expect(channelKeyed).toEqual([]);
    });

    it("a buyer whose profile publishes a key this browser does not keep signs, as with no key", async () => {
        const { count } = await countReplySignatures(holder, DRAFTS, reader({ status: "present", value: buyerKey.publicKeyHex }));
        expect(count).toEqual({ beforeRace: 1, duringRace: 1, atConfirmation: 0, atDelivery: 1 });
    });

    it("with no agent seller keyed, no signature is counted at delivery", async () => {
        const { count } = await countReplySignatures(holder, [CHANNEL_KEYED, AGENT_READ_FAILED], reader({ status: "absent" }));
        expect(count).toEqual({ beforeRace: 1, duringRace: 0, atConfirmation: 0, atDelivery: 0 });
    });

    it("a race whose drafts go out in their public form counts one more signature for an agent winner's confirmation", async () => {
        const { count } = await countReplySignatures(holder, DRAFTS, reader({ status: "absent" }), true);
        expect(count).toEqual({ beforeRace: 1, duringRace: 1, atConfirmation: 1, atDelivery: 1 });
    });

    it("a public-form race with no agent seller keyed counts no confirmation signature: the channel's winner gets the whole order under the reply key signed before the race", async () => {
        const { count } = await countReplySignatures(holder, [CHANNEL_KEYED, AGENT_READ_FAILED], reader({ status: "absent" }), true);
        expect(count).toEqual({ beforeRace: 1, duringRace: 0, atConfirmation: 0, atDelivery: 0 });
    });
});
