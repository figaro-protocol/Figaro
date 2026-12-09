/**
 * lib/shared/readDeployedCode.ts
 *
 * The chain reads a page makes to compare the code at an address with the
 * code a release builds: the runtime code itself, the three ERC-1967 storage
 * locations, a contract's EIP-712 domain, and a getter that answers one
 * 32-byte word. Every read takes its address as an argument and returns a
 * `NetworkRead`, so a failed read is never mistaken for an answer.
 *
 * The comparison itself is `lib/shared/compareRelease.ts`, which reads no
 * network.
 */

import { BaseError, ContractFunctionRevertedError, ContractFunctionZeroDataError, parseAbi, type Address, type Hex, type PublicClient } from "viem";
import { ABSENT, readNetwork, type NetworkRead } from "./networkRead";
import { UPGRADE_STORAGE_KEYS } from "@figaro-protocol/sdk";

/** The part of a viem public client these reads use. */
export type CodeReader = Pick<PublicClient, "getCode" | "readContract" | "request">;

/** The words at the three ERC-1967 storage locations. */
export interface ProxyLocations {
    implementation: Hex;
    admin: Hex;
    beacon: Hex;
}

/** The code at one address and its three proxy locations. */
export interface DeployedCode {
    /** The runtime code; `0x` when the chain holds no code at the address. */
    code: NetworkRead<Hex>;
    proxy: NetworkRead<ProxyLocations>;
}

/** The EIP-712 domain a contract answers with (ERC-5267). */
export interface Eip712DomainRead {
    name: string;
    version: string;
    chainId: bigint;
    verifyingContract: Address;
}

const EIP712_DOMAIN_ABI = parseAbi([
    "function eip712Domain() view returns (bytes1 fields, string name, string version, uint256 chainId, address verifyingContract, bytes32 salt, uint256[] extensions)",
]);
const GATEWAY_ABI = parseAbi(["function routes(bytes4) view returns (address verifier, bool frozen)"]);
const GETTER_NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

/** Read the runtime code at `address` and the three ERC-1967 locations. */
export async function readDeployedCode(client: CodeReader, address: Address): Promise<DeployedCode> {
    const word = async (location: Hex): Promise<Hex> => {
        const value: unknown = await client.request({ method: "eth_getStorageAt", params: [address, location, "latest"] } as never);
        if (typeof value !== "string" || !/^0x[0-9a-fA-F]{1,64}$/.test(value)) throw new Error(`no word at ${location}`);
        return value as Hex;
    };
    const [code, proxy] = await Promise.all([
        readNetwork("contracts:code", async () => (await client.getCode({ address })) ?? "0x"),
        readNetwork("contracts:proxy", async () => {
            const [implementation, admin, beacon] = await Promise.all([
                word(UPGRADE_STORAGE_KEYS["eip1967-implementation"]),
                word(UPGRADE_STORAGE_KEYS["eip1967-admin"]),
                word(UPGRADE_STORAGE_KEYS["eip1967-beacon"]),
            ]);
            return { implementation, admin, beacon };
        }),
    ]);
    return { code, proxy };
}

/** Whether a read error is the contract's own refusal (a revert, or no data
 *  for a function it does not have), as opposed to a read that reached no
 *  answer. */
function isRefusal(err: unknown): boolean {
    return err instanceof BaseError
        && Boolean(err.walk((e) => e instanceof ContractFunctionRevertedError || e instanceof ContractFunctionZeroDataError));
}

/** Read a getter that takes no argument and answers one static value, as the
 *  32-byte word it returns. `absent` when the contract refuses the call (it
 *  has no such function); `failed` when no answer was reached. */
export async function readGetterWord(client: CodeReader, address: Address, getter: string): Promise<NetworkRead<Hex>> {
    if (!GETTER_NAME.test(getter)) throw new Error(`"${getter}" is not a function name`);
    const abi = parseAbi([`function ${getter}() view returns (bytes32)`]);
    try {
        const value = await client.readContract({ address, abi, functionName: getter } as Parameters<CodeReader["readContract"]>[0]);
        return { status: "present", value: value as Hex };
    } catch (err) {
        if (isRefusal(err)) return ABSENT;
        console.warn(`[contracts:${getter}] network read failed:`, err);
        return { status: "failed" };
    }
}

/** Read `eip712Domain()` at `address`. */
export async function readEip712Domain(client: CodeReader, address: Address): Promise<NetworkRead<Eip712DomainRead>> {
    return readNetwork("contracts:eip712Domain", async () => {
        const [, name, version, chainId, verifyingContract] = await client.readContract({
            address, abi: EIP712_DOMAIN_ABI, functionName: "eip712Domain",
        });
        return { name, version, chainId, verifyingContract };
    });
}

/** The verifier a proof gateway routes `selector` to. */
export async function readGatewayRoute(client: CodeReader, gateway: Address, selector: Hex): Promise<NetworkRead<Address>> {
    return readNetwork("contracts:gatewayRoute", async () => {
        const [verifier] = await client.readContract({ address: gateway, abi: GATEWAY_ABI, functionName: "routes", args: [selector] });
        return verifier;
    });
}
