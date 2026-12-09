import { beforeEach, describe, expect, it, vi } from 'vitest';

// Batch and Core are equivalent to a reader: FigaroBatchVerifier emits
// FigaroCore's own order and process events for every batched order, so the
// order readers ask BOTH addresses and fold what they get in chain order. A
// reader that asked FigaroCore alone would render nothing for batched trade.

const { cachedGetLogsMock, CORE, VERIFIER } = vi.hoisted(() => ({
    cachedGetLogsMock: vi.fn(),
    CORE: '0x1111111111111111111111111111111111111111',
    VERIFIER: '0x2222222222222222222222222222222222222222',
}));

vi.mock('@/lib/core/eventCache', async () => ({
    ...(await import('../support/historyViewMock')).historyViewMock(),
    cachedGetLogs: (...args: unknown[]) => cachedGetLogsMock(...args),
    cachedGetReceiptLogs: vi.fn(),
}));

vi.mock('@/lib/core/contracts', async (importOriginal) => ({
    ...(await importOriginal<typeof import('@/lib/core/contracts')>()),
    CONTRACTS: { core: CORE, batchVerifier: VERIFIER },
}));

import { decodeEventLog, encodeEventTopics } from 'viem';
import { EV_ORDER_COMMITTED, EV_ORDER_SELLER } from '@figaro-protocol/sdk';
import { orderCommittedLog, word } from './__fixtures__/coreLogs';
import {
    getAllOrderCommitted,
    getAllOrderResolved,
    getCoreEvents,
} from '@/lib/core/indexer';


describe('the order readers fold both emitters', () => {
    beforeEach(() => {
        cachedGetLogsMock.mockReset();
        cachedGetLogsMock.mockImplementation(async (_id: number, opts: { address: string }) =>
            opts.address === CORE
                ? [{ blockNumber: 5n, logIndex: 1, transactionHash: '0xcore' }]
                : [
                      { blockNumber: 3n, logIndex: 0, transactionHash: '0xbatch-early' },
                      { blockNumber: 5n, logIndex: 0, transactionHash: '0xbatch-same-block' },
                  ],
        );
    });

    for (const [name, read] of [
        ['OrderCommitted', getAllOrderCommitted],
        ['OrderResolved', getAllOrderResolved],
    ] as const) {
        it(`${name} is read from the Core and the verifier, in chain order`, async () => {
            const logs = await read(31337);
            const asked = cachedGetLogsMock.mock.calls.map((c) => c[1].address).sort();
            expect(asked).toEqual([CORE, VERIFIER].sort());
            expect(cachedGetLogsMock.mock.calls.every((c) => c[1].eventName === name)).toBe(true);
            expect(logs.map((l) => l.transactionHash)).toEqual(['0xbatch-early', '0xbatch-same-block', '0xcore']);
        });
    }

    it('getCoreEvents reads every event of the triple from the Core and the verifier', async () => {
        const { committedLogs } = await getCoreEvents(31337);
        for (const name of ['OrderCommitted', 'OrderResolved', 'ProcessResolved']) {
            const asked = cachedGetLogsMock.mock.calls.filter((c) => c[1].eventName === name).map((c) => c[1].address).sort();
            expect(asked).toEqual([CORE, VERIFIER].sort());
        }
        expect(committedLogs.map((l) => l.transactionHash)).toEqual(['0xbatch-early', '0xbatch-same-block', '0xcore']);
    });

    it('a network with no verifier configured reads the Core alone', async () => {
        vi.resetModules();
        vi.doMock('@/lib/core/contracts', async (importOriginal) => ({
            ...(await importOriginal<typeof import('@/lib/core/contracts')>()),
            CONTRACTS: { core: CORE, batchVerifier: '' },
        }));
        const { getAllOrderCommitted: read } = await import('@/lib/core/indexer');
        await read(31337);
        expect(cachedGetLogsMock.mock.calls.map((c) => c[1].address)).toEqual([CORE]);
    });
});

describe('getOrderCommittedBySeller reads a batched order', () => {
    it('finds an order whose OrderSeller and OrderCommitted came from the verifier alone', async () => {
        vi.resetModules();
        vi.doMock('@/lib/core/contracts', async (importOriginal) => ({
            ...(await importOriginal<typeof import('@/lib/core/contracts')>()),
            CONTRACTS: { core: CORE, batchVerifier: VERIFIER },
        }));
        const { getOrderCommittedBySeller } = await import('@/lib/core/indexer');
        const SELLER = '0x3333333333333333333333333333333333333333';
        cachedGetLogsMock.mockReset();
        cachedGetLogsMock.mockImplementation(async (_id: number, opts: { address: string; eventName: string }) => {
            if (opts.address !== VERIFIER) return [];
            return opts.eventName === 'OrderSeller'
                ? [{ blockNumber: 4n, logIndex: 0, args: { orderHash: '0xabc', seller: SELLER } }]
                : opts.eventName === 'OrderCommitted'
                  ? [{ blockNumber: 4n, logIndex: 1, args: { orderHash: '0xabc', buyer: '0x4444' } }]
                  : [];
        });
        const logs = await getOrderCommittedBySeller(31337, SELLER);
        expect(logs).toHaveLength(1);
    });
});

describe('the readers over the bytes a node returns, from both emitters', () => {
    const P_DIRECT = `0x${'d1'.repeat(32)}` as const;
    const P_BATCH = `0x${'b1'.repeat(32)}` as const;
    const H_DIRECT = `0x${'0d'.repeat(32)}` as const;
    const H_BATCH = `0x${'0b'.repeat(32)}` as const;
    const H_OTHER = `0x${'0e'.repeat(32)}` as const;
    const BUYER = '0x00000000000000000000000000000000000000b1' as const;
    const SELLER = '0x00000000000000000000000000000000000000a1' as const;
    const OTHER_SELLER = '0x00000000000000000000000000000000000000a2' as const;

    /** A row as the event cache returns it: the node's log with the arguments viem decoded from it. */
    const row = <L extends { topics: readonly `0x${string}`[]; data: `0x${string}` }>(log: L, event: unknown) => ({
        ...log,
        args: decodeEventLog({ abi: [event as typeof EV_ORDER_COMMITTED], topics: log.topics as [`0x${string}`], data: log.data }).args,
    });
    const sellerRow = (address: string, orderHash: `0x${string}`, seller: `0x${string}`, blockNumber: bigint) => row({
        address, blockNumber, logIndex: 1, transactionHash: orderHash, blockHash: word(Number(blockNumber)),
        topics: encodeEventTopics({ abi: [EV_ORDER_SELLER], eventName: 'OrderSeller', args: { orderHash, seller } }) as `0x${string}`[],
        data: '0x' as const,
    }, EV_ORDER_SELLER);

    const LOGS: Record<string, Record<string, unknown[]>> = {
        [CORE]: {
            OrderCommitted: [
                row(orderCommittedLog({ address: CORE, blockNumber: 6n, orderHash: H_DIRECT, processId: P_DIRECT, buyer: BUYER, seller: SELLER, payment: 7n }), EV_ORDER_COMMITTED),
                row(orderCommittedLog({ address: CORE, blockNumber: 8n, orderHash: H_OTHER, processId: P_DIRECT, buyer: BUYER, seller: OTHER_SELLER, payment: 4n, runningTotal: 11n }), EV_ORDER_COMMITTED),
            ],
            OrderSeller: [sellerRow(CORE, H_DIRECT, SELLER, 6n), sellerRow(CORE, H_OTHER, OTHER_SELLER, 8n)],
        },
        [VERIFIER]: {
            OrderCommitted: [row(orderCommittedLog({ address: VERIFIER, blockNumber: 3n, orderHash: H_BATCH, processId: P_BATCH, buyer: BUYER, seller: SELLER, payment: 9n }), EV_ORDER_COMMITTED)],
            OrderSeller: [sellerRow(VERIFIER, H_BATCH, SELLER, 3n)],
        },
    };

    async function freshIndexer() {
        vi.resetModules();
        vi.doMock('@/lib/core/contracts', async (importOriginal) => ({
            ...(await importOriginal<typeof import('@/lib/core/contracts')>()),
            CONTRACTS: { core: CORE, batchVerifier: VERIFIER },
        }));
        cachedGetLogsMock.mockReset();
        cachedGetLogsMock.mockImplementation(async (_id: number, opts: { address: string; eventName: string }) =>
            LOGS[opts.address]?.[opts.eventName] ?? []);
        return import('@/lib/core/indexer');
    }

    it('getCoreEvents decodes every order of both paths, and splits them by the contract that emitted each', async () => {
        const { getCoreEvents: read } = await freshIndexer();
        const { events, byPath } = await read(31337);
        expect(events.orderCommitted.map((o) => [o.orderHash, o.processId, o.seller.toLowerCase(), o.payment])).toEqual([
            [H_BATCH, P_BATCH, SELLER, 9n],
            [H_DIRECT, P_DIRECT, SELLER, 7n],
            [H_OTHER, P_DIRECT, OTHER_SELLER, 4n],
        ]);
        const paths = Object.fromEntries(byPath.map((p) => [p.path, p.events.orderCommitted.map((o) => o.orderHash)]));
        expect(paths).toEqual({ direct: [H_DIRECT, H_OTHER], batch: [H_BATCH] });
    });

    it("getOrderCommittedBySeller returns the seller's orders on both paths, and no other seller's", async () => {
        const { getOrderCommittedBySeller } = await freshIndexer();
        const logs = await getOrderCommittedBySeller(31337, SELLER.toUpperCase().replace('0X', '0x'));
        expect(logs.map((l) => (l as unknown as { args: { orderHash: string } }).args.orderHash)).toEqual([H_BATCH, H_DIRECT]);
        expect(await getOrderCommittedBySeller(31337, '0x00000000000000000000000000000000000000a9')).toEqual([]);
    });

    it('processPath names the path whose contract committed the process', async () => {
        const { processPath } = await freshIndexer();
        expect(await processPath(31337, P_DIRECT)).toBe('direct');
        expect(await processPath(31337, P_BATCH)).toBe('batch');
        expect(await processPath(31337, `0x${'99'.repeat(32)}`)).toBeNull();
    });
});
