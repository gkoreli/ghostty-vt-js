/**
 * @module wasm/result
 *
 * `GhosttyResult`, the one result type of libghostty-vt's C API: `GHOSTTY_SUCCESS` is zero and every error is negative
 * (`dist/doxygen/pages/conventions.md`, "Results"). A failed call becomes a {@link GhosttyError} that names the
 * function and the result.
 *
 * @internal This module is not part of the public API.
 */

import { GhosttyResult } from "./abi.ts";

const RESULT_NAMES = new Map<number, string>(Object.entries(GhosttyResult).map(([name, value]) => [value, `GHOSTTY_${name}`]));

/** A libghostty-vt call that returned an error. */
export class GhosttyError extends Error {
  /** The C function that failed. */
  readonly functionName: string;
  /** Its `GhosttyResult`. */
  readonly result: number;

  constructor(functionName: string, result: number) {
    super(`${functionName} failed: ${RESULT_NAMES.get(result) ?? `result ${result}`}`);
    this.name = "GhosttyError";
    this.functionName = functionName;
    this.result = result;
  }
}

/** Throw a {@link GhosttyError} unless `result` is `GHOSTTY_SUCCESS`. */
export function check(functionName: string, result: number): void {
  if (result !== GhosttyResult.SUCCESS) throw new GhosttyError(functionName, result);
}

/** The result's C name, such as `GHOSTTY_OUT_OF_SPACE`. */
export function resultName(result: number): string {
  return RESULT_NAMES.get(result) ?? `result ${result}`;
}
