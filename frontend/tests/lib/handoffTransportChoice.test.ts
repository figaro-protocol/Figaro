/**
 * The message transport as an open set (`lib/data/handoff/channel.ts`):
 *
 *   - a transport decides from what the counterparty's published member
 *     profile declares in its `services`, under the transport's role name: the
 *     wallet inbox carries to a counterparty that declares it, with no probe of
 *     the counterparty, and probes one that declares nothing;
 *   - the role the visitor names in this browser (`chosenTransport.ts`) is
 *     asked first, and the others after it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { FigaroHandoffChannel as HandoffChannel } from "@/lib/data/handoff/sealedOrders";

vi.mock("@/lib/shared/e2e", () => ({ isE2EMockSession: () => false, isE2EDevnetSession: () => false }));
const inboxes = new Set<string>();
const probed: string[] = [];
const createXmtpChannelMock = vi.fn(async (address: string) => ({ tag: `inbox:${address}` }) as unknown as HandoffChannel);
vi.mock("@/lib/data/handoff/xmtpChannel", () => ({
    walletHasXmtpInbox: async (address: string) => {
        probed.push(address.toLowerCase());
        return inboxes.has(address.toLowerCase());
    },
    createXmtpChannel: (address: string) => createXmtpChannelMock(address),
}));
/** The published profiles, by member: only `services` is read. */
const profiles = new Map<string, { services?: Record<string, string> }>();
vi.mock("@/lib/registries/profileFetcher", () => ({
    profileReaderForChain: () => async (member: string) => profiles.get(member.toLowerCase()) ?? null,
}));

import { getHandoffChannel, handoffTransportRoles, registerHandoffTransport } from "@/lib/data/handoff/channel";
import { readChosenTransport, writeChosenTransport } from "@/lib/data/handoff/chosenTransport";

const signMessage = async () => "0xsig" as `0x${string}`;

beforeEach(() => {
    inboxes.clear();
    profiles.clear();
    probed.length = 0;
    createXmtpChannelMock.mockClear();
    window.localStorage.clear();
    writeChosenTransport(null);
});

describe("a transport decides from the counterparty's published profile", () => {
    it("the wallet inbox carries to a counterparty whose profile declares it, without probing the counterparty", async () => {
        const me = "0xa1a1000000000000000000000000000000000001";
        const them = "0xb1b1000000000000000000000000000000000001";
        inboxes.add(me);
        profiles.set(them, { services: { "wallet-inbox": them } });
        const ch = await getHandoffChannel(me, signMessage, them);
        expect((ch as unknown as { tag: string }).tag).toBe(`inbox:${me}`);
        expect(probed).toEqual([me]);
    });

    it("a counterparty whose profile declares other transports only is probed, and with no inbox the wallet inbox does not carry it", async () => {
        const me = "0xa2a2000000000000000000000000000000000002";
        const them = "0xb2b2000000000000000000000000000000000002";
        inboxes.add(me);
        profiles.set(them, { services: { mcp: "https://agent.example/mcp" } });
        const ch = await getHandoffChannel(me, signMessage, them);
        expect(createXmtpChannelMock).not.toHaveBeenCalled();
        expect(probed).toEqual([me, them]);
        // The wallet inbox does not carry it; a later role (this file's own) may.
        expect((ch as unknown as { tag?: string }).tag).not.toBe(`inbox:${me}`);
    });

    it("an empty entry declares nothing", async () => {
        const me = "0xa3a3000000000000000000000000000000000003";
        const them = "0xb3b3000000000000000000000000000000000003";
        inboxes.add(me);
        profiles.set(them, { services: { "wallet-inbox": "  " } });
        await getHandoffChannel(me, signMessage, them);
        expect(createXmtpChannelMock).not.toHaveBeenCalled();
    });
});

describe("the role the visitor names is asked first", () => {
    const opened: string[] = [];
    const servesAll = () => true;
    registerHandoffTransport("test-role-one", { serves: servesAll, open: async ({ address }) => { opened.push(`one:${address}`); return { tag: "one" } as unknown as HandoffChannel; } });
    registerHandoffTransport("test-role-two", { serves: servesAll, open: async ({ address }) => { opened.push(`two:${address}`); return { tag: "two" } as unknown as HandoffChannel; } });

    it("lists every registered role, in the order they are asked", () => {
        const roles = handoffTransportRoles();
        expect(roles.slice(0, 2)).toEqual(["e2e-message-bus", "wallet-inbox"]);
        expect(roles.indexOf("test-role-one")).toBeLessThan(roles.indexOf("test-role-two"));
    });

    it("with no role named the first that serves carries; with one named, that one does", async () => {
        // No signer: the wallet inbox serves no one, and the bus serves no e2e session.
        const me = "0xc1c1000000000000000000000000000000000001";
        const them = "0xd1d1000000000000000000000000000000000001";
        expect((await getHandoffChannel(me, undefined, them) as unknown as { tag: string }).tag).toBe("one");
        expect(writeChosenTransport("test-role-two")).toBe(true);
        expect(readChosenTransport()).toBe("test-role-two");
        expect((await getHandoffChannel(me, undefined, them) as unknown as { tag: string }).tag).toBe("two");
    });

    it("a named role that no transport is registered under changes nothing", async () => {
        writeChosenTransport("no-such-role");
        const me = "0xc2c2000000000000000000000000000000000002";
        expect((await getHandoffChannel(me, undefined, "0xd2d2000000000000000000000000000000000002") as unknown as { tag: string }).tag).toBe("one");
    });

    it("an empty name is refused and stores nothing", () => {
        expect(writeChosenTransport("   ")).toBe(false);
        expect(readChosenTransport()).toBeNull();
    });
});
