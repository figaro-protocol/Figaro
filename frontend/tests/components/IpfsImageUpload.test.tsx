/**
 * IpfsImageUpload. Proves that a failed upload says why beside the button and
 * reports no picture, and that the next upload clears it.
 */
import React from "react";
import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";

const uploadFile = vi.hoisted(() => vi.fn());
vi.mock("@/lib/shared/ipfsService", async (importOriginal) => ({
    ...(await importOriginal<typeof import("@/lib/shared/ipfsService")>()),
    DEFAULT_IPFS_SERVICE: { uploadFile },
}));

import { IpfsImageUpload } from "@/components/members/IpfsImageUpload";

describe("IpfsImageUpload", () => {
    it("shows why an upload failed, and clears it on the next one", async () => {
        const onChange = vi.fn();
        const { container } = render(<IpfsImageUpload value="" onChange={onChange} />);
        const pick = () => fireEvent.change(container.querySelector("input[type=file]")!, { target: { files: [new File(["x"], "x.png")] } });
        uploadFile.mockRejectedValueOnce(new Error("This browser has no IPFS node or pinning service set, so it cannot publish."));
        pick();
        expect((await screen.findByTestId("image-upload-error")).textContent).toContain("no IPFS node or pinning service set");
        expect(onChange).not.toHaveBeenCalled();
        uploadFile.mockResolvedValueOnce({ uri: "ipfs://picture" });
        pick();
        await waitFor(() => expect(onChange).toHaveBeenCalledWith("ipfs://picture"));
        expect(screen.queryByTestId("image-upload-error")).toBeNull();
    });
});
