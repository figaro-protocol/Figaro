import { BaseError, ContractFunctionRevertedError } from "viem";

/**
 * Map a contract's custom-error name to a user-facing message: one text for
 * every error in the ABIs the app decodes with (`@figaro-protocol/sdk`'s lists
 * and `abi/*.json`), written from the condition the contract raises it under.
 * `tests/lib/revertMessages.test.ts` fails when a contract gains an error with
 * no text here, or when this map keeps a text for an error no ABI holds. A name
 * two contracts raise has one text that fits each of them. The errors of the
 * token library the contracts build on (ERC-20, signatures, permit, safe
 * transfer) are listed too: a token's refusal surfaces through the same decode.
 */
/** The Core refuses a commitment whose payment is zero (`ZeroPayment`, FigaroCore.sol): the one
 *  wording of that rule, shown wherever a typed amount or a quote of zero is refused. */
export const ZERO_PAYMENT_MESSAGE = "The payment must be more than zero.";

/** `WitnessSwapAndCommitCoordinator` commits through `FigaroCore`: the one wording
 *  of the refusal of a swap-funded bond on the batch path. */
export const SWAP_FUNDED_DIRECT_ONLY = "A bond funded by a swap is committed through FigaroCore, so it is offered on the direct path alone.";

/**
 * What a claim says when a registry's transfer of the stake was refused
 * (`TransferFailed`). An account controlled by a key alone always receives
 * the native token, so the refusal comes from code: the wallet's own, or
 * that of the address the wallet entered after a first refusal. The line
 * holds for both. The claim surfaces read this exact line to offer the field for another
 * recipient (`useStakeRecipient`).
 */
export const STAKE_REFUSED =
    "The stake was refused where the registry sent it. Nothing changed. Sent to your own wallet, it was refused by the code your wallet carries: enter another wallet of yours to receive it, or change that code and claim again. Sent to an address you entered, it was refused by that address: enter another.";

export const FIGARO_ERROR_MESSAGES: Readonly<Record<string, string>> = {
    // FigaroCore
    DeadlineExpired: "The deadline in the signed commitment has passed, so it can no longer be submitted.",
    InvalidBuyerSignature: "The buyer's signature does not match this commitment.",
    InvalidSellerSignature: "The seller's signature does not match this commitment.",
    ZeroPayment: ZERO_PAYMENT_MESSAGE,
    ProcessAlreadyExists: "A process with this id already exists, so this commitment cannot open it again.",
    UnknownProcess: "No process with this id has been committed.",
    RunningTotalMismatch: "The running total in this commitment is not the process's running total plus this payment.",
    NotProcessBuyer: "Only the buyer who opened the process can add an order to it (a later order must name that buyer) or resolve it.",
    TokenMismatch: "The token of this order is not the token of the process.",
    OrderNotCommitted: "An order in the list is not an active order of this process: it was not committed, it is already resolved, or the commitment given does not match it.",
    NoActiveOrders: "This process has no active order left to resolve.",
    IncompleteOrderList: "The list must name every active order of the process, no fewer and no more.",
    DuplicateCommitment: "This commitment has already been submitted.",
    FeeOnTransferDetected: "The token moved a different amount than was sent, as a token that takes a cut of each transfer does. It is not supported.",
    InvalidRootRunningTotal: "The first order of a process must have a running total equal to its payment.",
    ProcessAlreadyResolved: "This process is already resolved, so it takes no further order.",
    // AttestationCoordinator
    NotAuthorized: "Only the seller of the order can attest as its seller, and only its buyer as its buyer.",
    UnknownOrder: "This order has not been committed.",
    OrderAlreadyResolved: "This order is already resolved, so it can no longer be attested.",
    InvalidInclusionProof: "The proof does not show this clause's data inside the agreement the parties signed.",
    // FigaroBatchVerifier
    StateRootMismatch: "The proof starts from a state that is not the verifier's current state.",
    ChainIdMismatch: "The proof was made for a different chain.",
    VerifyingContractMismatch: "The proof was made for a different verifier contract.",
    PositionHashMismatch: "The positions in this batch are not the ones the proof covers.",
    AttestationHashMismatch: "The attestations in this batch are not the ones the proof covers.",
    OperationsHashMismatch: "The operations in this batch are not the ones the proof covers.",
    MalformedOperationStream: "The operation list of this batch is malformed.",
    VerifierNotPinned: "The proof verifier does not name its own circuit, so it is refused.",
    BatchTimestampOutOfRange: "The time the batch was proved at is in the future.",
    PublicValuesLengthMismatch: "The proof's public values have the wrong length.",
    ZeroVerifier: "The proof verifier address is zero.",
    VerifierNotContract: "The proof verifier address holds no contract.",
    BuyerHasNoCode: "A buyer's resolution was authorized by contract code, but the buyer's wallet holds no code.",
    WalletCodeAuthorizationRefused: "The buyer's wallet code did not authorize resolving this process.",
    AttesterHasNoCode: "An attestation was authorized by contract code, but the attesting wallet holds no code.",
    WalletCodeAttestationRefused: "The attesting wallet's code did not authorize this attestation.",
    // Registries: the list of keys (one
    // source, KeyRegistry), and the members registry
    AlreadyRegistered: "This is already registered: the key of a clause, an agreement or a process design, or a wallet that is already a member.",
    NotRegistered: "Nothing is registered at this key, or this wallet is not a member.",
    NotRegisteredBy: "Only the wallet that made the registration can withdraw its stake.",
    AlreadyWithdrawn: "This registration was already withdrawn.",
    TransferFailed: STAKE_REFUSED,
    WrongDeposit: "The value sent is not the registry's registration stake.",
    WrongStake: "The value sent is not the registration stake.",
    EmptyContentURI: "The content address is empty.",
    ZeroKey: "The key must not be zero.",
    ZeroKind: "The kind must not be zero.",
    NothingPending: "No withdrawal is pending: none was requested, or its stake was already paid.",
    ZeroRecipient: "The stake cannot be paid to the zero address.",
    CooldownActive: "The stake is still locked: the withdrawal cooldown has not elapsed.",
    // Swap-funded bond (composability)
    NothingToFund: "Neither party chose to fund its bond by a swap.",
    SwapCallFailed: "The swap call failed.",
    OutputBelowBond: "The swap produced less of the process token than the bond needs.",
    // The token library the contracts build on
    ERC20InsufficientBalance: "The wallet's balance of this token is below the amount.",
    ERC20InsufficientAllowance: "The allowance given for this token is below the amount.",
    ERC20InvalidSender: "The sender of this token transfer is not valid.",
    ERC20InvalidReceiver: "The receiver of this token transfer is not valid.",
    ERC20InvalidApprover: "The approver of this token allowance is not valid.",
    ERC20InvalidSpender: "The spender of this token allowance is not valid.",
    ECDSAInvalidSignature: "The signature is not valid.",
    ECDSAInvalidSignatureLength: "The signature has the wrong length.",
    ECDSAInvalidSignatureS: "The signature's s value is not in the accepted range.",
    SafeERC20FailedOperation: "The token's transfer or approval call failed.",
    ReentrancyGuardReentrantCall: "A call entered the contract again while it was running.",
    InvalidShortString: "A short string given is not valid.",
    StringTooLong: "A string given is too long.",
};

/** A contract's revert table: a decoded error name (and its args) to a
 *  user-facing message, or null when the table has nothing to say. */
export type RevertMessage = (
    errorName: string | undefined,
    args: readonly unknown[] | undefined,
) => string | null;

/** The message for any decoded revert: the FigaroCore wording when the name
 *  is FigaroCore's, else the error name itself. */
export function contractRevertMessage(errorName: string | undefined): string | null {
    if (!errorName) return null;
    return FIGARO_ERROR_MESSAGES[errorName] ?? errorName;
}

/**
 * The ONE viem revert-extraction preamble: walk to the decoded
 * `ContractFunctionRevertedError`, hand its errorName + args to the caller's
 * message table, and fall through to the generic `toError` when the table
 * has nothing to say (a wallet rejection, an RPC failure). The translated
 * error keeps the decoded one as its `cause`.
 */
export function translateContractRevert(err: unknown, message: RevertMessage): Error {
    if (err instanceof BaseError) {
        const revert = err.walk(
            (e) => e instanceof ContractFunctionRevertedError,
        ) as ContractFunctionRevertedError | undefined;
        const translated = message(revert?.data?.errorName, revert?.data?.args);
        if (translated) return Object.assign(new Error(translated), { cause: err });
    }
    return toError(err);
}

type ErrorLike = {
    shortMessage?: unknown;
    message?: unknown;
};

function clamp(value: string, maxLength: number | undefined): string {
    if (maxLength && value.length > maxLength) {
        return value.slice(0, maxLength);
    }
    return value;
}

function normalize(value: unknown, maxLength: number | undefined): string | null {
    if (typeof value !== "string") return null;
    const trimmed = value.trim();
    if (!trimmed) return null;
    return clamp(trimmed, maxLength);
}

/**
 * Convert any thrown value into a user-facing message string.
 *
 * Priority:
 *  1. Decoded contract revert (viem `ContractFunctionRevertedError`) — map
 *     the FigaroCore `errorName` via `FIGARO_ERROR_MESSAGES`; fall through
 *     to the raw `errorName` for non-FigaroCore reverts. Requires the ABI
 *     to carry the error declarations (CORE_ABI does, as of `a757375`).
 *  2. User wallet rejection — viem `BaseError` whose message contains
 *     "User rejected" / "rejected".
 *  3. viem `BaseError.shortMessage` / `Error.message` — generic last-mile
 *     extraction for mempool / RPC / gas-estimation failures viem already
 *     classifies.
 *  4. Fallback string.
 */
/**
 * Coerce an unknown caught value to an `Error`. Replaces the
 * `err instanceof Error ? err : new Error(String(err))` pattern reinvented
 * across the seller + process design hooks.
 */
export function toError(value: unknown): Error {
    return value instanceof Error ? value : new Error(String(value));
}

export function extractErrorMessage(
    cause: unknown,
    fallback: string,
    options?: { maxLength?: number },
): string {
    const maxLength = options?.maxLength;

    if (cause instanceof BaseError) {
        const revertError = cause.walk(
            (err) => err instanceof ContractFunctionRevertedError,
        );
        if (revertError instanceof ContractFunctionRevertedError) {
            const message = contractRevertMessage(revertError.data?.errorName);
            if (message) return clamp(message, maxLength);
        }

        const short = cause.shortMessage ?? "";
        const msg = cause.message ?? "";
        if (short.includes("User rejected") || msg.includes("rejected")) {
            return "Transaction was rejected";
        }

        const extracted = normalize(cause.shortMessage, maxLength)
            ?? normalize(cause.message, maxLength);
        return extracted ?? fallback;
    }

    if (cause instanceof Error) {
        const message = normalize((cause as ErrorLike).shortMessage, maxLength)
            ?? normalize(cause.message, maxLength);
        return message ?? fallback;
    }

    if (typeof cause === "object" && cause !== null) {
        const message = normalize((cause as ErrorLike).shortMessage, maxLength)
            ?? normalize((cause as ErrorLike).message, maxLength);
        return message ?? fallback;
    }

    return fallback;
}

/** What a refusal says of the most orders one process may hold. */
export function resolveCapSentence(cap: number): string {
    return `${cap} is the most the SDK plans to fit in one atomic resolveProcess on this chain (its own estimate from the block's gas limit, not a limit the chain enforces).`;
}

/** The refusal of a commit whose payload lacks a signature. */
export const BOTH_SIGNATURES_REQUIRED = "Both signatures are required before an order can be committed.";

/** An order the chain already holds committed: what `/sign` shows in place of
 *  its acts, and what the order flow refuses a second send with. */
export const ORDER_COMMITTED_TEXT = "This order is already committed on the chain, so there is nothing to sign or submit.";
