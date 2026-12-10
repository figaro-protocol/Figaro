/**
 * qrWalletConnector — the connector for a wallet on another device, paired
 * by QR code, built at runtime from the project id this browser holds
 * (`walletConnectSetting.ts`).
 *
 * The connector is wagmi's `walletConnect`, loaded by dynamic import only
 * when an id is set, so a visitor with no id downloads none of it. It is
 * built with `showQrModal: false`: the page draws the pairing address as a
 * QR code itself (`components/runtime/QrWalletPairing.tsx`) from the
 * `display_uri` message the connector emits, and loads no modal of its own.
 *
 * The connector's provider is the optional peer package
 * `@walletconnect/ethereum-provider`, which the connector imports when its
 * provider is first asked for. The loader asks for it once: when the package
 * is absent, or the provider does not start, the loader gives no connector
 * and the picker offers no QR entry. A failure is asked again on the next
 * load.
 */
import type { Connector } from "wagmi";
import { loadOncePerKey } from "@/lib/shared/networkRead";
import { parseWalletConnectProjectId } from "@/lib/shared/walletConnectSetting";

/** wagmi's type for the QR connector. */
export const QR_CONNECTOR_TYPE = "walletConnect";

/** Whether `connector` is the QR connector this module builds. */
export function isQrConnector(connector: Pick<Connector, "type">): boolean {
    return connector.type === QR_CONNECTOR_TYPE;
}

const LOADED = new Map<string, Promise<Connector | null>>();

/** The QR connector for `projectId`, set up on the page's wagmi config, or
 *  null when the id is malformed, the connector does not load, or its
 *  provider does not start. One connector per id. */
export function loadQrWalletConnector(projectId: string): Promise<Connector | null> {
    const id = parseWalletConnectProjectId(projectId);
    if (id === null) return Promise.resolve(null);
    return loadOncePerKey(LOADED, id, async () => {
        try {
            const [{ walletConnect }, { config }] = await Promise.all([
                import("wagmi/connectors/walletConnect"),
                import("@/lib/shared/wagmi"),
            ]);
            const connector = config._internal.connectors.setup(walletConnect({ projectId: id, showQrModal: false }));
            await connector.getProvider();
            return connector as unknown as Connector;
        } catch {
            return null;
        }
    });
}
