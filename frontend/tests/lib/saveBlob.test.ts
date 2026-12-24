/**
 * `saveBlob` (`lib/shared/download.ts`): what the one browser download hands
 * the browser. The blob gets an object URL; an anchor in the document carries
 * that URL and the file name when it is clicked; afterwards the anchor is gone
 * and the URL is revoked.
 */
import { afterEach, expect, it, vi } from "vitest";
import { saveBlob } from "@/lib/shared/download";

// jsdom's URL has neither method; each is put back as it was.
const original = { createObjectURL: URL.createObjectURL, revokeObjectURL: URL.revokeObjectURL };

afterEach(() => {
    vi.restoreAllMocks();
    Object.assign(URL, original);
});

it("clicks an anchor in the document that carries the blob's URL and the file name, then removes it and revokes the URL", () => {
    const blob = new Blob(["{}"], { type: "application/json" });
    const events: string[] = [];
    const createObjectURL = vi.fn((b: Blob) => {
        events.push("create");
        return b === blob ? "blob:figaro/one" : "blob:figaro/other";
    });
    const revokeObjectURL = vi.fn(() => { events.push("revoke"); });
    Object.assign(URL, { createObjectURL, revokeObjectURL });

    const clicked: { href: string; download: string; inDocument: boolean }[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
        events.push("click");
        clicked.push({ href: this.href, download: this.download, inDocument: document.body.contains(this) });
    });

    saveBlob(blob, "audit-bundle.json");

    expect(clicked).toEqual([{ href: "blob:figaro/one", download: "audit-bundle.json", inDocument: true }]);
    expect(createObjectURL).toHaveBeenCalledWith(blob);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:figaro/one");
    expect(events).toEqual(["create", "click", "revoke"]);
    expect(document.querySelector("a")).toBeNull();
});
