/**
 * What the members registry answers for the member the landing and manage
 * pages show, the member's profile document, and the member's walk through
 * the leave flow. Constants and helpers only: importing it registers no
 * stand-in, and it imports no site module.
 */
import { fireEvent, screen } from "@testing-library/react";

/** The registration read of a registered member, one stable object. */
export const REGISTERED_MEMBER = {
    read: { status: "present", value: { registered: true, metadataURI: "ipfs://QmPriorProfile", registeredBlock: 1n } },
    refetch: () => Promise.resolve(),
};

/** The withdrawal reads: nothing owed, no release time, not withdrawable, unless `over` says otherwise. */
export const withdrawalStatus = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
    pending: { status: "present", value: 0n },
    releaseAt: { status: "pending" },
    withdrawable: { status: "present", value: false },
    refetch: () => {},
    ...over,
});

/** The member's pinned profile document, as `fetchMemberProfile` answers it: the page's heading is its name, "Seller". */
export const sellerProfile = (subjectAddress: string) => ({ name: "Seller", subjectAddress });

/** A profile's `processDesignBindings`: `subjectAddress` bound to each process design of `hashes`, in order. */
export const processDesignBindingsOf = <A extends string, H extends string>(subjectAddress: A, hashes: readonly H[]) =>
    hashes.map((processDesignHash, i) => ({ bindingId: `b-${i}`, subjectAddress, processDesignHash }));

/** On the rendered page of the member `sellerProfile` names: begin leaving, confirm, and wait for the page to say the member has left. */
export async function leaveRegistry(): Promise<void> {
    await screen.findByRole("heading", { name: "Seller" });
    fireEvent.click(screen.getByRole("button", { name: "Begin" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm and leave" }));
    await screen.findByText("You have left the registry.");
}
