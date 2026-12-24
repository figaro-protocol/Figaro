/**
 * The chain as a setting card on `/endpoints` reads it before it accepts an
 * address: whether code is there, and what the contract answers. `EMPTY` has
 * no code; every other address has some. `SILENT` is a contract a test states
 * no answer for. Constants and helpers only: importing it registers no
 * stand-in.
 *
 *     import { EMPTY, SILENT, checkNamed, deployedCodeClient } from "../support/deployedCodeClient";
 */
import { act, fireEvent, screen } from "@testing-library/react";
import { CHAIN_ID } from "./parties";

export const EMPTY = `0x${"e4".repeat(20)}`;
export const SILENT = `0x${"c4".repeat(20)}`;

/** A client whose contracts answer what `stated` gives, by lower-case address
 *  and function name; a read of any other contract reverts. */
export function deployedCodeClient(stated: Record<string, Record<string, unknown>>) {
    return {
        chain: { id: CHAIN_ID },
        getCode: async ({ address }: { address: string }) => (address.toLowerCase() === EMPTY ? undefined : "0x6080"),
        readContract: async ({ address, functionName }: { address: string; functionName: string }) => {
            const answers = stated[address.toLowerCase()];
            if (!answers) throw new Error("execution reverted");
            return answers[functionName];
        },
    };
}

/** Opens the card whose test ids start with `card`, types `address` and has it checked. */
export async function checkNamed(card: string, address: string) {
    fireEvent.click(screen.getByTestId(`${card}-change`));
    fireEvent.change(screen.getByTestId(`${card}-input`), { target: { value: address } });
    await act(async () => { fireEvent.click(screen.getByTestId(`${card}-check`)); });
}
