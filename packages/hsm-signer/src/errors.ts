import { err, ok, type Result } from "@pshkv/core";
import { redactSecrets, sanitizeErrorMessage } from "./redact.js";
import type { HsmError, HsmErrorCode } from "./types.js";

export function hsmError(
  code: HsmErrorCode,
  message: string,
  secrets: readonly string[] = [],
): HsmError {
  return {
    code,
    message: sanitizeErrorMessage(message, secrets),
  };
}

export function hsmErr(
  code: HsmErrorCode,
  message: string,
  secrets: readonly string[] = [],
): Result<never, HsmError> {
  return err(hsmError(code, message, secrets));
}

export function hsmOk<T>(value: T): Result<T, HsmError> {
  return ok(value);
}

export function publicHsmError(error: HsmError): HsmError {
  return {
    code: error.code,
    message: sanitizeErrorMessage(error.message),
  };
}

export function serializeHsmError(error: HsmError): string {
  return JSON.stringify(redactSecrets(publicHsmError(error)));
}
