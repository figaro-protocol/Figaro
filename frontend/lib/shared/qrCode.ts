/**
 * drawQrCode — the one QR-code drawing of the frontend: `payload` as a PNG
 * data URI `size` pixels wide, black on white, at the lowest error
 * correction, which holds the most data. The `qrcode` package is loaded by
 * dynamic import, so a page that draws no code downloads none of it.
 */
export async function drawQrCode(payload: string, size: number): Promise<string> {
    const QRCode = await import("qrcode");
    return QRCode.toDataURL(payload, {
        width: size,
        margin: 2,
        errorCorrectionLevel: "L",
        color: { dark: "#000000", light: "#ffffff" },
    });
}
