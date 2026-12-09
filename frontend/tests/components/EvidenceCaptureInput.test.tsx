/**
 * EvidenceCaptureInput — the evidence-capture format tenant.
 *
 * Publication is decided by the field's dispositions alone. A public field
 * pins the capture's mechanism-grain artifact and fills its URI. A private
 * field, a field inside a private field, or an unreadable disposition pins
 * nothing: the field is filled with the artifact's content address,
 * computed without publishing, and the raw capture stays with its holder.
 * An absent disposition is public, the published format's default.
 */
import { describe, expect, it, vi, afterEach, beforeEach } from "vitest";
import { render, screen, waitFor, cleanup } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { stringToBytes, type Hex } from "viem";
import { canonicalize } from "@figaro-protocol/sdk";
import { EvidenceCaptureInput } from "@/components/runtime/EvidenceCaptureInput";
import { checkContentAddress } from "@/lib/shared/contentAddress";
import { findRetainedRawCapture, toPublicEvidence, type DeviceEvidence } from "@/lib/shared/deviceEvidence";

const HOLDER = { address: "0x1111111111111111111111111111111111111111", chainId: 31337 };

const RAW: DeviceEvidence = {
    kind: "geolocation-cross-check",
    capturedAt: "2026-01-01T00:00:00.000Z",
    lat: 45.4642,
    lon: 9.19,
    accuracyM: 12,
    geohash: "u0nd9h",
    blinding: `0x${"ab".repeat(32)}` as Hex,
};

const pinJSON = vi.fn();
const unpin = vi.fn();
vi.mock("@/lib/shared/ipfsService", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/shared/ipfsService")>();
    return {
        ...actual,
        DEFAULT_IPFS_SERVICE: {
            ...actual.DEFAULT_IPFS_SERVICE,
            pinJSON: (data: unknown) => pinJSON(data),
            unpin: (cid: string) => unpin(cid),
            buildURI: (cid: string) => `ipfs://${cid}`,
        },
    };
});

vi.mock("@/lib/core/useWitnessHolder", () => ({ useWitnessHolder: () => HOLDER }));

vi.mock("@/lib/shared/deviceEvidence", async (importOriginal) => {
    const actual = await importOriginal<typeof import("@/lib/shared/deviceEvidence")>();
    return {
        ...actual,
        availableCaptures: () => ["geolocation-cross-check"],
        captureEvidence: async () => RAW,
    };
});

beforeEach(() => localStorage.clear());

afterEach(() => {
    cleanup();
    pinJSON.mockReset();
    unpin.mockReset();
});

const failIfPinned = () => pinJSON.mockImplementation(() => {
    throw new Error("pinJSON was called for a withheld field");
});

async function captureWith(props: Partial<Parameters<typeof EvidenceCaptureInput>[0]>) {
    const onChange = vi.fn();
    render(<EvidenceCaptureInput value="" onChange={onChange} testId="f-ev" {...props} />);
    await userEvent.click(screen.getByTestId("f-ev-capture-geolocation-cross-check"));
    return onChange;
}

describe("EvidenceCaptureInput — disposition decides publication", () => {
    it("a private field pins nothing and fills an address computed from the artifact's bytes", async () => {
        failIfPinned();
        const onChange = await captureWith({ disposition: "private" });
        await waitFor(() => expect(onChange).toHaveBeenCalledOnce());
        expect(pinJSON).not.toHaveBeenCalled();
        const uri = onChange.mock.calls[0][0] as string;
        // The address names the canonical artifact, checkable by anyone the
        // raw capture is disclosed to, and nothing was published under it.
        const bytes = stringToBytes(canonicalize(toPublicEvidence(RAW)));
        expect(checkContentAddress(uri, bytes)).toBe("match");
        expect(findRetainedRawCapture(HOLDER, uri)?.raw).toEqual(RAW);
        expect(screen.getByTestId("f-ev-withheld").textContent).toMatch(/stays with you and is not published/);
        expect(screen.queryByTestId("f-ev-capture-error")).toBeNull();
    });

    it("an unreadable disposition is withheld like a private one", async () => {
        failIfPinned();
        const onChange = await captureWith({ disposition: "secret" as unknown as "private" });
        await waitFor(() => expect(onChange).toHaveBeenCalledOnce());
        expect(pinJSON).not.toHaveBeenCalled();
    });

    it("a field inside a private field is withheld", async () => {
        failIfPinned();
        const onChange = await captureWith({ enclosingPrivate: true });
        await waitFor(() => expect(onChange).toHaveBeenCalledOnce());
        expect(pinJSON).not.toHaveBeenCalled();
    });

    it("a private capture the browser cannot keep fills nothing and says so", async () => {
        failIfPinned();
        const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
            throw new Error("quota");
        });
        try {
            const onChange = await captureWith({ disposition: "private" });
            await waitFor(() => expect(screen.getByTestId("f-ev-capture-error").textContent).toMatch(/could not keep the capture/));
            expect(onChange).not.toHaveBeenCalled();
            expect(pinJSON).not.toHaveBeenCalled();
        } finally {
            setItem.mockRestore();
        }
    });

    it("purging a private capture removes the local copy and unpins nothing", async () => {
        failIfPinned();
        const onChange = await captureWith({ disposition: "private" });
        await waitFor(() => expect(onChange).toHaveBeenCalledOnce());
        const uri = onChange.mock.calls[0][0] as string;
        cleanup();
        const onPurge = vi.fn();
        render(<EvidenceCaptureInput value={uri} onChange={onPurge} disposition="private" testId="f-ev" />);
        await userEvent.click(screen.getByTestId("f-ev-capture-purge"));
        await waitFor(() => expect(onPurge).toHaveBeenCalledWith(undefined));
        expect(unpin).not.toHaveBeenCalled();
        expect(findRetainedRawCapture(HOLDER, uri)).toBeNull();
    });

    it("an absent disposition is public and pins the artifact as before", async () => {
        pinJSON.mockResolvedValue("bafyartifact");
        const onChange = await captureWith({});
        await waitFor(() => expect(onChange).toHaveBeenCalledWith("ipfs://bafyartifact"));
        expect(pinJSON).toHaveBeenCalledWith(toPublicEvidence(RAW));
        expect(screen.queryByTestId("f-ev-withheld")).toBeNull();
    });

    it("an explicitly public field pins the artifact as before", async () => {
        pinJSON.mockResolvedValue("bafyartifact");
        const onChange = await captureWith({ disposition: "public" });
        await waitFor(() => expect(onChange).toHaveBeenCalledWith("ipfs://bafyartifact"));
        expect(pinJSON).toHaveBeenCalledOnce();
    });
});
