/**
 * connectorFirstTransport — the connected-wallet read routing policy.
 *
 * The transport's one job is per-request routing: e2e sessions go straight to
 * the http/mock leg (the wallet leg must never be consulted — the dev/test
 * window.ethereum shims serve only account/sign methods); otherwise the
 * connected wallet's EIP-1193 provider serves the read first and ANY wallet
 * failure falls through to http. The wallet leg is injected as a fake
 * Transport — the real leg is wagmi's `unstable_connector`, whose
 * disconnected/wrong-chain guards are wagmi's contract, not ours to re-test.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { answeringFetch, walletTransport } from "../support/scanEndpoint";
import { connectorFirstTransport } from "@/lib/shared/connectors";

const RPC_URL = "http://127.0.0.1:8545";

beforeEach(() => {
    window.sessionStorage.clear();
    vi.unstubAllGlobals();
});

/** A session in e2e `mode`: the HTTP leg answers `httpAnswer`, and the wallet leg an answer no test expects. */
function e2eSession(mode: string, httpAnswer: string) {
    window.sessionStorage.setItem("figaro:e2e-mode", mode);
    const fetchMock = answeringFetch(httpAnswer);
    const walletRequest = vi.fn(async () => "0xbad");
    const transport = connectorFirstTransport(RPC_URL, undefined, walletTransport(walletRequest))({});
    return { fetchMock, walletRequest, transport };
}

describe("connectorFirstTransport", () => {
    it("routes a read through the connected wallet's provider; http is untouched", async () => {
        const fetchMock = answeringFetch("0xdead");
        const walletRequest = vi.fn(async () => "0x2a");
        const transport = connectorFirstTransport(RPC_URL, undefined, walletTransport(walletRequest))({});

        await expect(transport.request({ method: "eth_blockNumber" })).resolves.toBe("0x2a");
        expect(walletRequest).toHaveBeenCalledOnce();
        expect(fetchMock).not.toHaveBeenCalled();
    });

    it("falls through to http on ANY wallet-leg failure", async () => {
        const fetchMock = answeringFetch("0x1");
        const walletRequest = vi.fn(async () => {
            throw new Error("Provider is disconnected.");
        });
        const transport = connectorFirstTransport(RPC_URL, undefined, walletTransport(walletRequest))({});

        await expect(transport.request({ method: "eth_blockNumber" })).resolves.toBe("0x1");
        expect(walletRequest).toHaveBeenCalledOnce();
        expect(fetchMock).toHaveBeenCalledOnce();
    });

    it("never consults the wallet leg in a devnet e2e session", async () => {
        const { fetchMock, walletRequest, transport } = e2eSession("devnet", "0x5");

        await expect(transport.request({ method: "eth_blockNumber" })).resolves.toBe("0x5");
        expect(walletRequest).not.toHaveBeenCalled();
        expect(fetchMock).toHaveBeenCalledOnce();
    });

    it("never consults the wallet leg in a mock e2e session — the mock short-circuit answers", async () => {
        const { fetchMock, walletRequest, transport } = e2eSession("mock", "0xbad");

        // mockAwareHttp's ?e2e=mock short-circuit serves the stubbed default.
        await expect(transport.request({ method: "eth_blockNumber" })).resolves.toBe("0x0");
        expect(walletRequest).not.toHaveBeenCalled();
        expect(fetchMock).not.toHaveBeenCalled();
    });
});
