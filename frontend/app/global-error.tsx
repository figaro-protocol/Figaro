'use client'

import { useEffect } from 'react'
import { Copy, Check } from 'lucide-react'
import { PageErrorHead } from '@/components/shared/PageErrorHead'
import { useCopied } from '@/lib/shared/clipboard'

export default function GlobalError({
    error,
    reset,
}: {
    error: Error & { digest?: string }
    reset: () => void
}) {
    const { copied, copy } = useCopied();

    useEffect(() => {
        // Log critical error
        console.error('Global error:', error)
    }, [error])

    const copyError = () => {
        const text = `Error: ${error.message}${error.digest ? `\nDigest: ${error.digest}` : ''}\n${error.stack ?? ''}`;
        void copy(text);
    };

    return (
        <html lang="en">
            <body className="bg-canvas text-ink-primary">
                <div className="min-h-screen flex items-center justify-center p-4">
                    <div className="max-w-md w-full bg-paper border border-default rounded-lg p-8 text-center">
                        <PageErrorHead title="Critical Error" digest={error.digest}>
                            A critical error occurred. Please refresh the page to continue.
                        </PageErrorHead>

                        <div className="flex flex-col gap-3">
                            {/* Raw: global-error renders outside the app shell, without the design-system CSS the Button primitive needs. */}
                            <button
                                onClick={reset}
                                className="px-6 py-3 bg-paper border border-default text-ink-primary font-semibold rounded-lg"
                            >
                                Try again
                            </button>

                            {/* Raw: global-error renders outside the app shell, without the design-system CSS the Button primitive needs. */}
                            <button
                                onClick={copyError}
                                className="px-6 py-3 bg-paper border border-default text-ink-primary font-semibold rounded-lg inline-flex items-center justify-center gap-2"
                            >
                                {copied ? <Check className="w-4 h-4" /> : <Copy className="w-4 h-4" />}
                                {copied ? 'Copied' : 'Copy Error Details'}
                            </button>

                            {/* Raw: global-error renders outside the app shell, without the design-system CSS the Button primitive needs. */}
                            <button
                                onClick={() => window.location.href = '/'}
                                className="px-6 py-3 bg-paper border border-default text-ink-primary font-semibold rounded-lg"
                            >
                                Go home
                            </button>
                        </div>
                    </div>
                </div>
            </body>
        </html>
    )
}
