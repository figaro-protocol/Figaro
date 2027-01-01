/**
 * deployment — how the runtime's tools open a Figaro deployment to read it:
 * its record, the addresses the record names, a client of its chain, and the
 * block every event scan starts at.
 */

import * as fs from "node:fs";
import { createPublicClient, http } from "viem";
import { addressesFromDeploymentRecord } from "@figaro-protocol/sdk";

/**
 * `deploymentRecord` is the record or the path of its file. The scan starts at
 * `deploymentBlock` — `DEPLOYMENT_BLOCK`, when the host set one — and
 * otherwise at the record's own `deploymentBlock`. An empty value is none.
 */
export function openDeployment({ rpcUrl, deploymentRecord, deploymentBlock = process.env.DEPLOYMENT_BLOCK }) {
    const record = typeof deploymentRecord === "string"
        ? JSON.parse(fs.readFileSync(deploymentRecord, "utf-8"))
        : deploymentRecord;
    return {
        record,
        addresses: addressesFromDeploymentRecord(record),
        client: createPublicClient({ transport: http(rpcUrl) }),
        fromBlock: BigInt(deploymentBlock || (record.deploymentBlock ?? 0)),
    };
}
