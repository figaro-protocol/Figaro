import type { Account, WalletClient } from "viem";

/** The wallet's own account. A wallet with none is refused; `who` names the refusing path. */
export function requireAccount(wallet: WalletClient, who: string): Account {
    if (!wallet.account) throw new Error(`${who}: wallet has no account`);
    return wallet.account;
}
