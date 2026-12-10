"use client";

import { useCallback, useState } from "react";
import { useConnect, type Connector } from "wagmi";
import { Button } from "@/components/ui/Button";
import { ModalChrome } from "@/components/ui/ModalChrome";
import { QrWalletPairing } from "@/components/runtime/QrWalletPairing";
import { useOfferedWallets, useWalletPicker } from "@/hooks/useWalletChoice";
import { isQrConnector } from "@/lib/shared/qrWalletConnector";

/** The line shown in place of a connect control when the browser offers no wallet. */
export const NO_WALLET_FOUND = "No wallet was found in this browser.";

/**
 * The icon a wallet announced, shown only when it is an inline image.
 * EIP-6963 asks a wallet to announce its icon as a data URI; any other
 * address would make the browser fetch from wherever it points, so it is
 * not shown.
 */
function announcedIcon(connector: Connector): string | undefined {
    const icon = connector.icon?.trim();
    return icon && icon.startsWith("data:image/") ? icon : undefined;
}

/** What an entry says: the name the wallet announced, or, for the QR
 *  connection this site offers while a project id is set, what it does. */
function walletLabel(connector: Connector): string {
    return isQrConnector(connector) ? "A wallet on another device, by QR code" : connector.name;
}

/**
 * One button per wallet this browser offers, each under the name and icon
 * the wallet announced. Nothing here is a bundled list: the entries are the
 * connectors wagmi built from the browser's EIP-6963 announcements, and the
 * bare `window.ethereum` connector where no announced wallet is that provider
 * (`offeredWallets`, `lib/shared/connectors.ts`).
 */
function WalletList({
    wallets,
    onChoose,
}: {
    wallets: readonly Connector[];
    onChoose: (connector: Connector) => void;
}) {
    if (wallets.length === 0) {
        return (
            <p className="text-sm text-ink-body" data-testid="wallet-picker-none">
                {NO_WALLET_FOUND}
            </p>
        );
    }
    return (
        <ul className="flex flex-col gap-2" data-testid="wallet-picker-list">
            {wallets.map((connector) => {
                const icon = isQrConnector(connector) ? undefined : announcedIcon(connector);
                return (
                    <li key={connector.uid}>
                        <Button
                            type="button"
                            variant="outline"
                            onClick={() => onChoose(connector)}
                            data-testid={isQrConnector(connector) ? "wallet-picker-qr" : "wallet-picker-option"}
                            className="w-full justify-start gap-3"
                        >
                            {icon && (
                                // eslint-disable-next-line @next/next/no-img-element -- The icon is the data URI the wallet announced at runtime.
                                <img src={icon} alt="" width={24} height={24} className="h-6 w-6 shrink-0" />
                            )}
                            <span>{walletLabel(connector)}</span>
                        </Button>
                    </li>
                );
            })}
        </ul>
    );
}

/**
 * WalletPicker — the one wallet picker of a page, mounted in `app/providers.tsx`.
 *
 * Every connect affordance opens it through `useWalletPicker` when the
 * browser offers several wallets, or none (`useConnectInjected`). Choosing a
 * wallet asks that wallet to connect and closes the picker. Choosing the QR
 * connection keeps the picker open on its pairing code
 * (`QrWalletPairing`) until the wallet connects or the visitor closes it.
 * Connecting signs nothing and creates no account.
 */
export function WalletPicker() {
    const open = useWalletPicker((state) => state.open);
    const setOpen = useWalletPicker((state) => state.setOpen);
    const offered = useOfferedWallets();
    const { connect } = useConnect();
    // The QR connector being paired, while its code is shown.
    const [pairing, setPairing] = useState<Connector | null>(null);
    const close = useCallback(() => {
        setPairing(null);
        setOpen(false);
    }, [setOpen]);
    const connectPairing = useCallback(() => {
        if (pairing) connect({ connector: pairing }, { onSuccess: close, onError: () => setPairing(null) });
    }, [connect, pairing, close]);

    if (!open || offered === null) return null;

    return (
        <ModalChrome
            onClose={close}
            aria-labelledby="wallet-picker-title"
            data-testid="wallet-picker"
            panelClassName="bg-paper rounded-lg shadow-xl max-w-sm w-full p-5 flex flex-col gap-4"
        >
            <h2 id="wallet-picker-title" className="text-lg font-semibold text-ink-primary">
                Choose a wallet
            </h2>
            {pairing ? (
                <QrWalletPairing connector={pairing} connect={connectPairing} />
            ) : (
                <WalletList
                    wallets={offered}
                    onChoose={(connector) => {
                        if (isQrConnector(connector)) {
                            setPairing(connector);
                            return;
                        }
                        connect({ connector });
                        close();
                    }}
                />
            )}
            <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={close}
                className="self-end"
                data-testid="wallet-picker-close"
            >
                Close
            </Button>
        </ModalChrome>
    );
}
