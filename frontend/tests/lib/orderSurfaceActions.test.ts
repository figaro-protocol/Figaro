import { describe, expect, it, vi } from 'vitest';

import { handleOrderSurfaceFailure } from '@/lib/shared/orderSurfaceActions';

describe('orderSurfaceActions', () => {
    it('runs pre-error side effects before forwarding commitment failures', () => {
        const onBeforeError = vi.fn();
        const onError = vi.fn();
        const error = new Error('boom');

        const message = handleOrderSurfaceFailure(error, {
            failureMessage: 'fallback failure',
            onBeforeError,
            onError,
        });

        expect(message).toBe('boom');
        expect(onBeforeError).toHaveBeenCalledTimes(1);
        expect(onError).toHaveBeenCalledWith('boom', error);
    });

    it('shows the caller failure message when the thrown value carries no text', () => {
        const onError = vi.fn();
        expect(handleOrderSurfaceFailure('not an error object', { failureMessage: 'fallback failure', onError })).toBe('fallback failure');
        expect(handleOrderSurfaceFailure(new Error('   '), { failureMessage: 'fallback failure', onError })).toBe('fallback failure');
        expect(onError).toHaveBeenNthCalledWith(1, 'fallback failure', 'not an error object');
    });

    it('cuts the shown message at maxErrorLength and leaves it whole without one', () => {
        const onError = vi.fn();
        const error = new Error('x'.repeat(50));
        expect(handleOrderSurfaceFailure(error, { failureMessage: 'f', maxErrorLength: 10, onError })).toBe('x'.repeat(10));
        expect(handleOrderSurfaceFailure(error, { failureMessage: 'f', onError })).toBe('x'.repeat(50));
    });

    it('logs the error under the label when one is given, and logs nothing otherwise', () => {
        const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const error = new Error('boom');
        handleOrderSurfaceFailure(error, { failureMessage: 'f', logLabel: 'commit failed', onError: vi.fn() });
        expect(log).toHaveBeenCalledExactlyOnceWith('commit failed', error);
        log.mockClear();
        handleOrderSurfaceFailure(error, { failureMessage: 'f', onError: vi.fn() });
        expect(log).not.toHaveBeenCalled();
        log.mockRestore();
    });
});
