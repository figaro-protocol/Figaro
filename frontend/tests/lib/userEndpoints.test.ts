/**
 * userEndpoints — the analyst token is stored beside the analyst endpoint, in
 * this browser only, and only a header-safe token survives the round trip.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { hostOf, readUserEndpoints, writeUserEndpoints } from "@/lib/shared/userEndpoints";
import { NOT_ENDPOINTS } from "../support/notEndpoints";
import { setUserEndpoints } from "../support/browserState";

describe("userEndpoints — the analyst token", () => {
    beforeEach(() => window.localStorage.clear());

    it("round-trips beside the analyst endpoint, trimmed", () => {
        writeUserEndpoints({ analystUrl: "https://analyst.example.com/", analystToken: "  run-token-1\n" });
        expect(readUserEndpoints()).toMatchObject({
            analystUrl: "https://analyst.example.com",
            analystToken: "run-token-1",
        });
    });

    it("drops a token that could not stand in a request header", () => {
        for (const bad of ["two words", "tab\there", "non-ascii-é", "", "   "]) {
            writeUserEndpoints({ analystUrl: "https://analyst.example.com", analystToken: bad });
            expect(readUserEndpoints().analystToken).toBeUndefined();
        }
    });

    it("an unset token reads as absent", () => {
        writeUserEndpoints({ analystUrl: "https://analyst.example.com" });
        expect(readUserEndpoints().analystToken).toBeUndefined();
    });
});

describe("userEndpoints — the RPC endpoint is one per chain", () => {
    beforeEach(() => window.localStorage.clear());

    it("an endpoint set on one chain is not read on another", () => {
        writeUserEndpoints({ rpcUrl: "https://sepolia.example.com" }, 11155111);
        expect(readUserEndpoints(11155111).rpcUrl).toBe("https://sepolia.example.com");
        expect(readUserEndpoints(1).rpcUrl).toBeUndefined();
    });

    it("setting one chain's endpoint keeps another's, and clearing it clears that chain's only", () => {
        writeUserEndpoints({ rpcUrl: "https://sepolia.example.com" }, 11155111);
        writeUserEndpoints({ rpcUrl: "https://mainnet.example.com" }, 1);
        expect(readUserEndpoints(11155111).rpcUrl).toBe("https://sepolia.example.com");
        expect(readUserEndpoints(1).rpcUrl).toBe("https://mainnet.example.com");
        writeUserEndpoints({}, 1);
        expect(readUserEndpoints(1).rpcUrl).toBeUndefined();
        expect(readUserEndpoints(11155111).rpcUrl).toBe("https://sepolia.example.com");
    });

    it("an RPC endpoint stored under no chain is read for no chain: one chain's node never answers for another", () => {
        setUserEndpoints({ rpcUrl: "https://nameless.example.com" });
        expect(readUserEndpoints(11155111).rpcUrl).toBeUndefined();
        expect(readUserEndpoints(1).rpcUrl).toBeUndefined();
    });

    it("the second endpoint to compare with is one per chain too, and kept apart from the endpoint read", () => {
        writeUserEndpoints({ rpcUrl: "https://sepolia.example.com", crossCheckRpcUrl: "https://second.example.com/" }, 11155111);
        expect(readUserEndpoints(11155111)).toMatchObject({ rpcUrl: "https://sepolia.example.com", crossCheckRpcUrl: "https://second.example.com" });
        expect(readUserEndpoints(1).crossCheckRpcUrl).toBeUndefined();
        writeUserEndpoints({ rpcUrl: "https://mainnet.example.com" }, 1);
        expect(readUserEndpoints(11155111).crossCheckRpcUrl).toBe("https://second.example.com");
        writeUserEndpoints({ rpcUrl: "https://sepolia.example.com" }, 11155111);
        expect(readUserEndpoints(11155111).crossCheckRpcUrl).toBeUndefined();
    });

    it("the other endpoints are the reader's on every chain", () => {
        writeUserEndpoints({ ipfsGatewayUrl: "https://gateway.example.com", rpcUrl: "https://sepolia.example.com" }, 11155111);
        expect(readUserEndpoints(1).ipfsGatewayUrl).toBe("https://gateway.example.com");
    });
});

describe("userEndpoints — what is stored as an endpoint", () => {
    it.each(NOT_ENDPOINTS)("stores nothing for a string that is not an http or https URL with a host: %s", (url) => {
        writeUserEndpoints({ analystUrl: url, rpcUrl: url });
        expect(readUserEndpoints()).toMatchObject({ analystUrl: undefined, rpcUrl: undefined });
    });
});

describe("hostOf — an endpoint named by its host alone", () => {
    it("keeps the host and drops a key carried in the path or the query", () => {
        expect(hostOf("https://rpc.example.com:8443/v2/SECRET?key=K")).toBe("rpc.example.com:8443");
    });

    it("names nothing for no URL or one that does not parse", () => {
        expect(hostOf(undefined)).toBeNull();
        expect(hostOf("")).toBeNull();
        expect(hostOf("not a url")).toBeNull();
    });
});
