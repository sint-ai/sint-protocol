/**
 * Fail-closed invocation helpers for untrusted plugin hooks.
 *
 * Plugin authors may throw. The runtime converts throws, rejections, and
 * timeouts into structured denials and never treats them as authorization.
 *
 * @module @pshkv/bridge-plugin/invoke
 */

import { err, ok, type Result } from "@pshkv/core";
import { pluginError, type BridgeAdapterPluginError } from "./errors.js";

export async function invokePluginHook<T>(
  pluginId: string,
  hook: string,
  timeoutMs: number,
  run: () => Promise<T> | T,
): Promise<Result<T, BridgeAdapterPluginError>> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const pending = Promise.resolve().then(run);
  pending.catch(() => {
    // The timeout path may win the race; swallow a later plugin rejection.
  });
  try {
    const value = await Promise.race([
      pending,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(new Error(`PLUGIN_TIMEOUT:${hook}`));
        }, timeoutMs);
      }),
    ]);
    return ok(value);
  } catch (cause) {
    const message = cause instanceof Error ? cause.message : "unknown plugin error";
    if (message === `PLUGIN_TIMEOUT:${hook}`) {
      return err(pluginError(
        "PLUGIN_TIMEOUT",
        `Plugin hook ${hook} exceeded ${timeoutMs}ms`,
        pluginId,
      ));
    }
    return err(pluginError(
      "PLUGIN_UNHANDLED_ERROR",
      `Plugin hook ${hook} failed: ${message}`,
      pluginId,
    ));
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export function unwrapPluginResult<T>(
  pluginId: string,
  hook: string,
  result: Result<T, BridgeAdapterPluginError>,
): Result<T, BridgeAdapterPluginError> {
  if (result.ok) return result;
  return err({
    ...result.error,
    pluginId: result.error.pluginId ?? pluginId,
    reason: result.error.reason || `Plugin hook ${hook} returned an error`,
  });
}
