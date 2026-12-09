"use client";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { WagmiProvider } from "wagmi";
import { config } from "@/lib/shared/wagmi";
import { Toaster } from "sonner";
import { ChainGuard } from "@/components/runtime/ChainGuard";
import { CommerceProvider } from "@/lib/checkout";
import { RpcBanner } from "@/components/runtime/RpcBanner";
import ClientInit from "@/components/runtime/ClientInit";
import { ClauseSpecsLoader } from "@/components/runtime/ClauseSpecsLoader";
import { HandoffCleanupProvider } from "@/components/runtime/HandoffCleanupProvider";
import { CommitmentSignPreviewProvider } from "@/components/runtime/CommitmentSignPreviewProvider";
import { ConfigurationBanner } from "@/components/runtime/ConfigurationBanner";
import { WalletPicker } from "@/components/shared/WalletPicker";
import { ActiveNetworkLine } from "@/components/runtime/ActiveNetworkLine";
import { PageDeploymentNotice, PageDeploymentUrl } from "@/components/runtime/PageDeployment";

const queryClient = new QueryClient();

export function Providers({ children }: { children: React.ReactNode }) {
    return (
        <WagmiProvider config={config}>
            <QueryClientProvider client={queryClient}>
                <ChainGuard>
                    <CommerceProvider>
                        <ConfigurationBanner />
                        <ActiveNetworkLine />
                        <PageDeploymentNotice />
                        <PageDeploymentUrl />
                        <ClientInit />
                        <ClauseSpecsLoader />
                        <HandoffCleanupProvider />
                        <CommitmentSignPreviewProvider />
                        <WalletPicker />
                        {children}
                    </CommerceProvider>
                </ChainGuard>
                <Toaster
                    position="top-right"
                    richColors
                    theme="dark"
                    closeButton
                    duration={4000}
                    visibleToasts={3}
                />
                <RpcBanner />
            </QueryClientProvider>
        </WagmiProvider>
    );
}
