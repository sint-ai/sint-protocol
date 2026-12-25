/**
 * Fail-closed circuit breaker for HSM signing.
 *
 * CLOSED ──(N failures)──▶ OPEN
 * OPEN ──(halfOpenAfterMs)──▶ HALF_OPEN
 * HALF_OPEN ──(success)──▶ CLOSED
 * HALF_OPEN ──(failure)──▶ OPEN
 */

import type { HsmCircuitBreakerConfig, HsmCircuitState } from "./types.js";

const DEFAULT_FAILURE_THRESHOLD = 3;
const DEFAULT_SUCCESS_THRESHOLD = 1;
const DEFAULT_HALF_OPEN_AFTER_MS = 5_000;

export class HsmCircuitBreaker {
  private state: HsmCircuitState = "CLOSED";
  private failures = 0;
  private successes = 0;
  private openedAt = 0;
  private readonly failureThreshold: number;
  private readonly successThreshold: number;
  private readonly halfOpenAfterMs: number;
  private readonly now: () => number;

  constructor(
    config: HsmCircuitBreakerConfig = {},
    now: () => number = () => Date.now(),
  ) {
    this.failureThreshold = config.failureThreshold ?? DEFAULT_FAILURE_THRESHOLD;
    this.successThreshold = config.successThreshold ?? DEFAULT_SUCCESS_THRESHOLD;
    this.halfOpenAfterMs = config.halfOpenAfterMs ?? DEFAULT_HALF_OPEN_AFTER_MS;
    this.now = now;
  }

  getState(): HsmCircuitState {
    this.maybeHalfOpen();
    return this.state;
  }

  canAttempt(): boolean {
    this.maybeHalfOpen();
    return this.state !== "OPEN";
  }

  recordSuccess(): HsmCircuitState {
    this.maybeHalfOpen();
    if (this.state === "HALF_OPEN") {
      this.successes += 1;
      if (this.successes >= this.successThreshold) {
        this.state = "CLOSED";
        this.failures = 0;
        this.successes = 0;
      }
      return this.state;
    }
    this.failures = 0;
    this.state = "CLOSED";
    return this.state;
  }

  recordFailure(): HsmCircuitState {
    this.maybeHalfOpen();
    this.successes = 0;
    if (this.state === "HALF_OPEN") {
      this.trip();
      return this.state;
    }
    this.failures += 1;
    if (this.failures >= this.failureThreshold) {
      this.trip();
    }
    return this.state;
  }

  private trip(): void {
    this.state = "OPEN";
    this.openedAt = this.now();
    this.failures = this.failureThreshold;
  }

  private maybeHalfOpen(): void {
    if (this.state !== "OPEN") return;
    if (this.now() - this.openedAt >= this.halfOpenAfterMs) {
      this.state = "HALF_OPEN";
      this.successes = 0;
    }
  }
}
