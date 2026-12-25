import { hsmError } from "./errors.js";
import type { HsmError } from "./types.js";

export const DEFAULT_HSM_TIMEOUT_MS = 2_000;

export async function withHsmTimeout<T>(
  operation: Promise<T>,
  timeoutMs: number,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      reject(hsmError("HSM_TIMEOUT", "HSM operation timed out"));
    }, timeoutMs);
  });

  try {
    return await Promise.race([operation, timeout]);
  } finally {
    if (timer !== undefined) {
      clearTimeout(timer);
    }
  }
}

export function isHsmError(value: unknown): value is HsmError {
  return (
    typeof value === "object" &&
    value !== null &&
    "code" in value &&
    "message" in value &&
    typeof (value as HsmError).code === "string" &&
    typeof (value as HsmError).message === "string"
  );
}
