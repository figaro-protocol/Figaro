/**
 * The one stand-in for `@/lib/core/useTokenApproval` the component tests
 * share: an allowance that covers every amount, with no approve pending,
 * confirming, mined or failed. From an async factory, as Vitest hoists
 * `vi.mock`:
 *
 *     vi.mock("@/lib/core/useTokenApproval", async () => (await import("../support/tokenApprovalMock")).tokenApprovalMock(
 *         (args) => { approval.args.push(args); },
 *         () => ({ needsApproval: () => !approval.covered }),
 *     ));
 *
 * `asked` is told what the component handed the hook (the token, the owner
 * and the spender) on every call. `over` is read on every call too, so a test
 * that changes the approval's state between renders is answered with the
 * change; what it returns replaces the idle answer member by member.
 *
 * It imports no site module.
 */
import { vi } from "vitest";

export interface TokenApprovalAsked {
    tokenAddress?: string;
    owner?: string;
    spender?: string;
}

export function tokenApprovalMock(
    asked: (args: TokenApprovalAsked) => void = () => undefined,
    over: (args: TokenApprovalAsked) => Record<string, unknown> = () => ({}),
) {
    return {
        default: (args: TokenApprovalAsked) => {
            asked(args);
            return {
                needsApproval: () => false,
                approve: vi.fn(),
                isApprovePending: false,
                isApproveConfirming: false,
                isApproveSuccess: false,
                isApproveError: false,
                ...over(args),
            };
        },
    };
}
