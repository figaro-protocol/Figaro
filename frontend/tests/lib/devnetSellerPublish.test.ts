// @vitest-environment node
//
// The devnet seller's profile goes to the local node through the site's own
// publisher, which refuses a node that answers no address.

import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { bindProcessDesignAsSeller } from "../../../sdk/scripts/devnet-seller.mjs";

describe("the devnet seller's profile publish", () => {
    let server: Server;
    let api: string;

    beforeAll(async () => {
        server = createServer((req, res) => {
            req.resume();
            req.on("end", () => res.writeHead(200, { "content-type": "application/json" }).end("{}"));
        });
        await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
        api = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    });
    afterAll(() => new Promise<void>((resolve) => void server.close(() => resolve())));

    it("sends no registry transaction when the node answers no address", async () => {
        const writeContract = vi.fn(async () => "0x01");
        const pub = {
            getChainId: async () => 31337,
            readContract: async () => true,
            simulateContract: async () => ({ request: {} }),
            waitForTransactionReceipt: async () => ({ status: "success" }),
        };
        await expect(bindProcessDesignAsSeller({
            pub, wallet: { account: { address: "0x70997970C51812dc3A010C7d01b50e0d17dc79C8" }, writeContract },
            membersRegistry: "0x5FbDB2315678afecb367f032d93F642f64180aa3", processDesignHash: `0x${"11".repeat(32)}`,
            ipfsApiUrl: api, readProfile: async () => null, name: "Devnet seller", sealingPublicKeyHex: undefined,
        })).rejects.toThrow();
        expect(writeContract).not.toHaveBeenCalled();
    });
});
