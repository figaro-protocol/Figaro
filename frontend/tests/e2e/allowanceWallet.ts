/**
 * allowanceWallet.ts — a wallet that grants the ETH allowance an order pays a
 * relay's operator from, for accounts whose keys a spec holds.
 *
 * It answers the two ERC-7715 methods the site calls
 * (https://eips.ethereum.org/EIPS/eip-7715) as MetaMask does: the grant is a
 * delegation of the Delegation Framework v1.3.0, and the account holds the
 * framework's EIP-7702 code, set when it first grants. The framework's
 * contracts stand at their own addresses: a public chain holds them, and
 * `scripts/deploy-local.sh` sets them on the devnet.
 */
import { createPublicClient, createWalletClient, http, toHex, type Address, type Chain, type Hex } from 'viem';
import type { PrivateKeyAccount } from 'viem/accounts';
import { DELEGATION_FRAMEWORK, ETH_ALLOWANCE_PERMISSION, signOrderAllowance, type ExecutionPermissionRequest } from '@figaro-protocol/sdk';

/** Give `account` the framework's EIP-7702 code, by an authorization its own
 *  key signs, unless it holds code already. */
export async function installAccountCode(account: PrivateKeyAccount, chain: Chain, rpcUrl: string): Promise<void> {
    const reader = createPublicClient({ chain, transport: http(rpcUrl) });
    if ((await reader.getCode({ address: account.address })) !== undefined) return;
    const wallet = createWalletClient({ account, chain, transport: http(rpcUrl) });
    const authorization = await wallet.signAuthorization({ contractAddress: DELEGATION_FRAMEWORK.accountCode, executor: 'self' });
    await reader.waitForTransactionReceipt({ hash: await wallet.sendTransaction({ to: account.address, authorizationList: [authorization] }) });
}

/** The allowance of `amount` wei in all from `account` to `operator`, until
 *  `expiry` (seconds). */
export const grantAllowance = (account: PrivateKeyAccount, operator: Address, amount: bigint, chainId: number, expiry: number): Promise<Hex> =>
    // Each grant is its own: the enforcer counts what one delegation spent.
    signOrderAllowance(account, { operator, amount, chainId, expiry, salt: BigInt(Date.now()) });

/** The answer to `wallet_getSupportedExecutionPermissions`. */
export const supportedPermissions = (chainId: number) => ({
    [ETH_ALLOWANCE_PERMISSION]: { chainIds: [toHex(chainId)], ruleTypes: ['expiry'] },
});

/** The answer to `wallet_requestExecutionPermissions`: the request granted as
 *  asked. */
export async function grantRequest(account: PrivateKeyAccount, request: ExecutionPermissionRequest, chain: Chain, rpcUrl: string): Promise<unknown[]> {
    await installAccountCode(account, chain, rpcUrl);
    const context = await grantAllowance(account, request.to, BigInt(request.permission.data.allowanceAmount), chain.id, request.rules[0].data.timestamp);
    return [{ ...request, context, dependencies: [], delegationManager: DELEGATION_FRAMEWORK.delegationManager }];
}
