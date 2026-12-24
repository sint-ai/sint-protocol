/**
 * In-process safety-controller simulator.
 *
 * Deterministic permit resolver for tests and local fixtures. It is not a
 * hardware, vendor, or independent simulator integration.
 *
 * @module @sint/gate-policy-gateway/in-process-safety-controller
 */

import type { SintRequest } from "@pshkv/core";
import type { SafetyPermitPlugin } from "./safety-permit.js";
import {
  iso8601FromMs,
  type SafetyControllerPermitResponse,
} from "./safety-controller-contract.js";
import type { EstopState, InterlockState, PermitState } from "./safety-permit.js";

export interface SafetyControllerClock {
  now(): number;
  advance?(ms: number): void;
}

export interface InProcessSafetyControllerOptions {
  readonly clock: SafetyControllerClock;
  readonly permitState?: PermitState;
  readonly interlockState?: InterlockState;
  readonly estopState?: EstopState;
  readonly controllerId?: string;
  readonly source?: SafetyControllerPermitResponse["source"];
  /** Simulated controller delay applied to the injected clock, in milliseconds. */
  readonly delayMs?: number;
  /** Observation age relative to the clock after delay, in milliseconds. */
  readonly observationAgeMs?: number;
  /** When true, resolvePermit never settles so the gateway timeout path can run. */
  readonly hang?: boolean;
  /** When set, the response requestId is replaced with this value. */
  readonly requestIdOverride?: string;
  /** When true, omit required response fields so schema validation fails closed. */
  readonly malformed?: boolean;
}

/**
 * In-process SafetyPermitPlugin that returns a typed controller response.
 */
export class InProcessSafetyController implements SafetyPermitPlugin {
  readonly responses: SafetyControllerPermitResponse[] = [];

  constructor(private readonly options: InProcessSafetyControllerOptions) {}

  async resolvePermit(request: SintRequest): Promise<SafetyControllerPermitResponse | undefined> {
    if (this.options.hang) {
      return new Promise(() => undefined);
    }

    const delayMs = this.options.delayMs ?? 0;
    if (delayMs > 0) {
      this.options.clock.advance?.(delayMs);
    }

    if (this.options.malformed) {
      return {
        permitState: "granted",
        observedAt: "not-a-timestamp",
        source: "mock",
      };
    }

    const nowMs = this.options.clock.now();
    const observationAgeMs = this.options.observationAgeMs ?? 0;
    const response: SafetyControllerPermitResponse = {
      requestId: (this.options.requestIdOverride ?? request.requestId) as SafetyControllerPermitResponse["requestId"],
      permitState: this.options.permitState ?? "granted",
      interlockState: this.options.interlockState ?? "closed",
      estopState: this.options.estopState ?? "clear",
      controllerId: this.options.controllerId ?? "in-process-safety-controller",
      observedAt: iso8601FromMs(nowMs - observationAgeMs),
      respondedAt: iso8601FromMs(nowMs),
      source: this.options.source ?? "mock",
    };
    this.responses.push(response);
    return response;
  }
}

/** Mutable clock for deterministic handshake and staleness tests. */
export class ManualSafetyControllerClock implements SafetyControllerClock {
  constructor(private currentMs: number) {}

  now(): number {
    return this.currentMs;
  }

  advance(ms: number): void {
    this.currentMs += ms;
  }

  set(ms: number): void {
    this.currentMs = ms;
  }
}
