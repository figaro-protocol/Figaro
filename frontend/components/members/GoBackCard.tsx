import type { ReactNode } from "react";
import Link from "@/components/shared/Link";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";

/** The card a wizard step shows in place of itself while the profile step
 *  lacks what it needs: why, and the way back to that step. */
export function GoBackCard({ label, children }: { label: string; children: ReactNode }) {
    return (
        <Card className="p-6 space-y-4">
            {children}
            <Link href="/members/identity">
                <Button variant="outline">{label}</Button>
            </Link>
        </Card>
    );
}
