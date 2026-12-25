/**
 * The two ways the tests make a 32-byte value that stands for nothing real:
 * a number padded to a word, and the hash of a label.
 */
import { keccak256, toHex } from "viem";

type Hex = `0x${string}`;

/** `n` as a 32-byte word. */
export const word = (n: number | bigint): Hex => `0x${n.toString(16).padStart(64, "0")}`;

/** The keccak256 of `label`'s UTF-8 bytes. */
export const labelHash = (label: string): Hex => keccak256(toHex(label));
