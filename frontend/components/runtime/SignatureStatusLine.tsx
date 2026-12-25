/**
 * Which of an order's two signatures are on it: the buyer's and the seller's,
 * each "Signed" or "Pending".
 */
export function SignatureStatusLine({ hasBuyerSig, hasSellerSig }: { hasBuyerSig: boolean; hasSellerSig: boolean }) {
    const tone = (signed: boolean) => (signed ? "bg-success/20 text-success-fg" : "bg-warning/20 text-warning-fg");
    return (
        <div className="flex gap-2 text-xs">
            <span className={`px-2 py-0.5 rounded ${tone(hasBuyerSig)}`}>
                Buyer: {hasBuyerSig ? "Signed" : "Pending"}
            </span>
            <span className={`px-2 py-0.5 rounded ${tone(hasSellerSig)}`}>
                Seller: {hasSellerSig ? "Signed" : "Pending"}
            </span>
        </div>
    );
}
