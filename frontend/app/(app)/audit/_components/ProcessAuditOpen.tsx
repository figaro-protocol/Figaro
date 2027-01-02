"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button } from "@/components/ui/Button";
import { Input } from "@/components/ui/Input";
import { isBytes32Hex } from "@/lib/shared/evm";
import { processAuditHref } from "@/lib/shared/processAuditHref";

/** The spectator's front door to the full process audit: paste a process ID,
 *  open `/audit/view?process=<id>` — no wallet, no account, anyone's trade. */
export function ProcessAuditOpen() {
    const router = useRouter();
    const [processId, setProcessId] = useState("");
    const trimmed = processId.trim();
    const valid = isBytes32Hex(trimmed);

    return (
        <form
            className="flex flex-wrap items-end gap-3"
            data-testid="process-audit-open"
            onSubmit={(e) => {
                e.preventDefault();
                if (valid) router.push(processAuditHref(trimmed));
            }}
        >
            <label className="grow min-w-64 block text-sm text-ink-body">
                Process ID
                <Input
                    type="text"
                    value={processId}
                    onChange={(e) => setProcessId(e.target.value)}
                    placeholder="0x…"
                    data-testid="process-audit-input"
                    className="mt-1 font-mono text-xs"
                />
            </label>
            <Button type="submit" disabled={!valid} data-testid="process-audit-go">
                Open the process audit
            </Button>
        </form>
    );
}
