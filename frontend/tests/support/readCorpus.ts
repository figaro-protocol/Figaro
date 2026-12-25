/**
 * The graph corpus as `useGraphCorpus` gives it once every read has landed.
 * Import it below the test's stand-ins: it loads the hook itself.
 */
import { expect } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import { useGraphCorpus, type GraphCorpus } from "@/lib/data/graphCorpus";

export async function readCorpus(): Promise<GraphCorpus> {
    const { result } = renderHook(() => useGraphCorpus());
    await waitFor(() => expect(result.current.status).toBe("present"));
    if (result.current.status !== "present") throw new Error("corpus not present");
    return result.current.value;
}
