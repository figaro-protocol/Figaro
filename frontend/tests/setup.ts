import '@testing-library/jest-dom';
import { vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import { afterEach, beforeEach } from 'vitest';
import { disconnectUnitWallet } from './support/unitWallet';

// Default test mode: auto-approve commitment-sign confirmation modals so
// unit tests don't deadlock waiting for a Provider that isn't mounted.
// A test that exercises the modal calls
// `_setSignPreviewMode_TESTING_ONLY(null)` in its own `beforeEach`, which runs
// after this one, and the modal then waits for its Confirm.
// The module is imported here, inside the hook, never at the top of this file:
// a top-level import would load it, and the public client it reads the
// chain's clock from, before a test file's stand-ins are registered.
// A test file may stand in for a module this one reads when it loads (the
// user's endpoints, for one) with a stand-in under which it cannot load. Such a
// file cannot reach the signing modal either, since the same stand-ins hold for
// every import the file makes, so there is no modal to approve and the failed
// load is passed over.
beforeEach(async () => {
    const preview = await import('@/lib/checkout/orderPreview').catch(() => null);
    preview?._setSignPreviewMode_TESTING_ONLY('auto-approve');
});

// Cleanup after each test
afterEach(() => {
    cleanup();
    disconnectUnitWallet();
});

// Mock Next.js router
vi.mock('next/navigation', () => ({
    useRouter() {
        return {
            push: vi.fn(),
            replace: vi.fn(),
            prefetch: vi.fn(),
        };
    },
    useSearchParams() {
        return new URLSearchParams();
    },
    usePathname() {
        return '/';
    },
}));

// Mock Wagmi hooks. `useAccount` answers as wagmi does: disconnected, with
// no address, unless the test connects a wallet (`connectUnitWallet`,
// tests/support/unitWallet.ts).
vi.mock('wagmi', async () => {
    const { unitAccount } = await import('./support/unitWallet');
    return {
    createConfig() {
        return {};
    },
    // The connector transport (connectorFirstTransport's default wallet leg):
    // in unit tests there is never a connected wallet, so the leg rejects —
    // exactly what the real unstable_connector does when disconnected —
    // and callers fall through to the http leg. Tests that exercise the
    // wallet leg inject their own fake Transport instead.
    unstable_connector() {
        return () => ({
            config: {},
            request: async () => {
                throw new Error('unit tests have no connected wallet');
            },
            value: undefined,
        });
    },
    useAccount() {
        return unitAccount();
    },
    useChainId() {
        return 1;
    },
    useConnect() {
        return {
            connect: vi.fn(),
            connectAsync: vi.fn(),
            connectors: [],
            isPending: false,
        };
    },
    useConnectors() {
        return [];
    },
    useDisconnect() {
        return {
            disconnect: vi.fn(),
            disconnectAsync: vi.fn(),
        };
    },
    useWriteContract() {
        return {
            writeContract: vi.fn(),
            writeContractAsync: vi.fn(),
            data: undefined,
            isPending: false,
        };
    },
    useWaitForTransactionReceipt() {
        return {
            isLoading: false,
            isSuccess: false,
        };
    },
    useReadContract() {
        return {
            data: undefined,
        };
    },
    usePublicClient() {
        return null;
    },
    useWatchContractEvent() {
        return undefined;
    },
    useSignTypedData() {
        return {
            signTypedDataAsync: vi.fn(),
        };
    },
};
});
