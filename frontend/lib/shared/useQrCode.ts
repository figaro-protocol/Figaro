import { useEffect, useState } from "react";
import { drawQrCode } from "@/lib/shared/qrCode";
import { useDepsChanged } from "@/lib/shared/useDepsChanged";

/** A drawn code: its data URI once drawn, and whether the draw was refused
 *  (a payload past a QR code's capacity). */
export interface QrCodeDraw {
    url: string | null;
    unavailable: boolean;
}

const NOTHING: QrCodeDraw = { url: null, unavailable: false };

/**
 * useQrCode — `payload` drawn as a QR code `size` pixels wide
 * (`drawQrCode`), kept in state. A draw that lands after the inputs changed
 * is ignored. With no payload the code is cleared on the render the inputs
 * change. A draw that is refused leaves no image and says `unavailable`;
 * each caller shows what it wants for that.
 */
export function useQrCode(payload: string | null, size: number): QrCodeDraw {
    const [draw, setDraw] = useState<QrCodeDraw>(NOTHING);
    const inputsChanged = useDepsChanged([payload, size]);
    if (inputsChanged && payload === null && draw !== NOTHING) setDraw(NOTHING);
    useEffect(() => {
        if (payload === null) return;
        let canceled = false;
        void drawQrCode(payload, size).then(
            (url) => { if (!canceled) setDraw({ url, unavailable: false }); },
            () => { if (!canceled) setDraw({ url: null, unavailable: true }); },
        );
        return () => { canceled = true; };
    }, [payload, size]);
    return draw;
}
