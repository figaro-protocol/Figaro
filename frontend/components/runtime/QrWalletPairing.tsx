"use client";

import { useEffect, useRef, useState } from "react";
import type { Connector } from "wagmi";
import { drawQrCode } from "@/lib/shared/qrCode";

/** The size of the drawn code, in pixels. */
const QR_SIZE = 220;

/**
 * QrWalletPairing — the pairing code of the QR connection, drawn by this
 * page. It listens for the pairing address the QR connector emits
 * (`display_uri`, `lib/shared/qrWalletConnector.ts`), then starts the
 * connection (`connect`), and draws that address as a QR code with the
 * address in full beside it. Until the connector emits an address the card
 * says it is waiting; nothing stands in for the code.
 */
export function QrWalletPairing({ connector, connect }: { connector: Connector; connect: () => void }) {
    const [uri, setUri] = useState<string | null>(null);
    const [image, setImage] = useState<string | null>(null);
    const started = useRef(false);

    useEffect(() => {
        const onMessage = (message: { type: string; data?: unknown }) => {
            if (message.type === "display_uri" && typeof message.data === "string") setUri(message.data);
        };
        connector.emitter.on("message", onMessage);
        if (!started.current) {
            started.current = true;
            connect();
        }
        return () => {
            connector.emitter.off("message", onMessage);
        };
    }, [connector, connect]);

    useEffect(() => {
        if (!uri) return;
        let live = true;
        void drawQrCode(uri, QR_SIZE).then(
            (url) => { if (live) setImage(url); },
            () => { if (live) setImage(null); },
        );
        return () => { live = false; };
    }, [uri]);

    if (!uri) {
        return (
            <p className="text-sm text-ink-body" data-testid="qr-pairing-waiting">
                Waiting for the pairing code…
            </p>
        );
    }
    return (
        <div className="flex flex-col items-center gap-3" data-testid="qr-pairing">
            {image && (
                // eslint-disable-next-line @next/next/no-img-element -- A data URI drawn in this page.
                <img src={image} alt="Pairing code for a wallet on another device" width={QR_SIZE} height={QR_SIZE} data-testid="qr-pairing-code" />
            )}
            <p className="text-xs text-ink-body">
                Scan the code with the wallet on your phone, or open this pairing address in it:
            </p>
            <p className="font-mono text-[11px] break-all text-ink-muted" data-testid="qr-pairing-uri">{uri}</p>
        </div>
    );
}
