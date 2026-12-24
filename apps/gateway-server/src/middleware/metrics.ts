/**
 * SINT Gateway Server — Prometheus-Compatible Metrics.
 *
 * In-process counters, gauges, and histograms exposed
 * via GET /v1/metrics in Prometheus text format.
 *
 * @module @sint/gateway-server/middleware/metrics
 */

import { Hono } from "hono";
import type { Context, Next } from "hono";
import type { PolicyDecision } from "@pshkv/core";
import type { ServerContext } from "../server.js";
import { snapshotOperatorMetrics } from "../operator-metrics.js";

/** Simple counter metric. */
class Counter {
  private values = new Map<string, number>();

  inc(labels: Record<string, string> = {}): void {
    const key = this.labelsKey(labels);
    this.values.set(key, (this.values.get(key) ?? 0) + 1);
  }

  format(name: string, help: string): string {
    const lines = [`# HELP ${name} ${help}`, `# TYPE ${name} counter`];
    for (const [key, value] of this.values) {
      lines.push(`${name}${key} ${value}`);
    }
    return lines.join("\n");
  }

  private labelsKey(labels: Record<string, string>): string {
    const entries = Object.entries(labels);
    if (entries.length === 0) return "";
    return "{" + entries.map(([k, v]) => `${k}="${v}"`).join(",") + "}";
  }
}

/** Simple gauge metric. */
class Gauge {
  private value = 0;

  set(v: number): void {
    this.value = v;
  }

  inc(): void {
    this.value++;
  }

  dec(): void {
    this.value--;
  }

  format(name: string, help: string): string {
    return `# HELP ${name} ${help}\n# TYPE ${name} gauge\n${name} ${this.value}`;
  }
}

/** Simple histogram metric with fixed buckets. */
class Histogram {
  private readonly buckets: number[];
  private counts: number[] = [];
  private sum = 0;
  private count = 0;

  constructor(buckets: number[] = [10, 50, 100, 250, 500, 1000, 5000, 10000]) {
    this.buckets = buckets.sort((a, b) => a - b);
    this.counts = new Array(this.buckets.length + 1).fill(0);
  }

  observe(value: number): void {
    this.sum += value;
    this.count++;
    for (let i = 0; i < this.buckets.length; i++) {
      if (value <= this.buckets[i]!) {
        this.counts[i]!++;
        return;
      }
    }
    this.counts[this.buckets.length]!++;
  }

  format(name: string, help: string): string {
    const lines = [`# HELP ${name} ${help}`, `# TYPE ${name} histogram`];
    let cumulative = 0;
    for (let i = 0; i < this.buckets.length; i++) {
      cumulative += this.counts[i]!;
      lines.push(`${name}_bucket{le="${this.buckets[i]}"} ${cumulative}`);
    }
    cumulative += this.counts[this.buckets.length]!;
    lines.push(`${name}_bucket{le="+Inf"} ${cumulative}`);
    lines.push(`${name}_sum ${this.sum}`);
    lines.push(`${name}_count ${this.count}`);
    return lines.join("\n");
  }
}

const VERIFY_FAILURE_CODES = new Set([
  "TOKEN_NOT_FOUND",
  "TOKEN_SUBJECT_MISMATCH",
  "TOKEN_REVOKED",
  "TOKEN_INVALID",
  "INVALID_SIGNATURE",
  "TOKEN_EXPIRED",
  "MALFORMED_TOKEN",
  "UNKNOWN_ISSUER",
  "UNSUPPORTED_CRYPTO_PROFILE",
  "DELEGATION_DEPTH_EXCEEDED",
]);

/** Metrics registry. */
export const metrics = {
  requestsTotal: new Counter(),
  approvalQueueSize: new Gauge(),
  approvalResolutionMs: new Histogram(),
  tokenOperationsTotal: new Counter(),
  policyDecisionsTotal: new Counter(),
  verifyFailuresTotal: new Counter(),
  safeStopsTotal: new Counter(),
  lineageVerifiedTotal: new Counter(),
};

/** Record a PolicyGateway decision for Prometheus scrapes. Does not change the decision. */
export function recordDecisionMetrics(decision: PolicyDecision): void {
  metrics.policyDecisionsTotal.inc({ decision: decision.action });
  const code = decision.denial?.policyViolated;
  if (decision.action === "deny" && code && VERIFY_FAILURE_CODES.has(code)) {
    metrics.verifyFailuresTotal.inc({ code });
  }
}

/** Middleware that tracks request metrics. */
export function metricsMiddleware() {
  return async (c: Context, next: Next) => {
    const start = Date.now();
    await next();

    const path = new URL(c.req.url).pathname;
    const method = c.req.method;
    const status = String(c.res.status);

    metrics.requestsTotal.inc({ method, path, status });

    // Track approval resolution latency
    if (path.includes("/approvals/") && path.includes("/resolve")) {
      metrics.approvalResolutionMs.observe(Date.now() - start);
    }

    // Track token operations
    if (path.startsWith("/v1/tokens")) {
      const op = path.includes("revoke") ? "revoke" : path.includes("delegate") ? "delegate" : "issue";
      metrics.tokenOperationsTotal.inc({ operation: op });
    }
  };
}

/** Prometheus-compatible metrics endpoint. */
export function metricsRoutes(ctx?: ServerContext): Hono {
  const app = new Hono();

  app.get("/v1/metrics", (c) => {
    if (ctx) {
      metrics.approvalQueueSize.set(ctx.approvalQueue.size);
    }
    const sections = [
      metrics.requestsTotal.format("sint_requests_total", "Total HTTP requests"),
      metrics.approvalQueueSize.format("sint_approval_queue_size", "Current approval queue size"),
      metrics.approvalResolutionMs.format(
        "sint_approval_resolution_ms",
        "Approval resolution latency in milliseconds",
      ),
      metrics.tokenOperationsTotal.format(
        "sint_token_operations_total",
        "Total token operations",
      ),
      metrics.policyDecisionsTotal.format(
        "sint_policy_decisions_total",
        "PolicyGateway decisions by action",
      ),
      metrics.verifyFailuresTotal.format(
        "sint_verify_failures_total",
        "Token or receipt verification failures by code",
      ),
      metrics.safeStopsTotal.format(
        "sint_safe_stops_total",
        "Safe-stop and emergency-stop events observed by the gateway process",
      ),
      metrics.lineageVerifiedTotal.format(
        "sint_lineage_verified_total",
        "Digest-only VLA lineage verification events observed by the gateway process",
      ),
    ];

    if (ctx) {
      const snapshot = snapshotOperatorMetrics(ctx);
      sections.push(
        [
          "# HELP sint_operator_policy_decisions Policy decisions derived from the evidence ledger",
          "# TYPE sint_operator_policy_decisions gauge",
          `sint_operator_policy_decisions{decision="allow"} ${snapshot.decisions.allow}`,
          `sint_operator_policy_decisions{decision="deny"} ${snapshot.decisions.deny}`,
          `sint_operator_policy_decisions{decision="escalate"} ${snapshot.decisions.escalate}`,
          `sint_operator_policy_decisions{decision="transform"} ${snapshot.decisions.transform}`,
        ].join("\n"),
        [
          "# HELP sint_operator_verify_failures Verify failures derived from the evidence ledger",
          "# TYPE sint_operator_verify_failures gauge",
          `sint_operator_verify_failures ${snapshot.verifyFailures.total}`,
        ].join("\n"),
        [
          "# HELP sint_operator_safe_stops Safe-stop events derived from the evidence ledger",
          "# TYPE sint_operator_safe_stops gauge",
          `sint_operator_safe_stops ${snapshot.safeStops.total}`,
        ].join("\n"),
        [
          "# HELP sint_operator_lineage_verified Digest-only lineage verifications from the evidence ledger",
          "# TYPE sint_operator_lineage_verified gauge",
          `sint_operator_lineage_verified ${snapshot.lineage.verified}`,
        ].join("\n"),
        [
          "# HELP sint_operator_approval_latency_p50_ms Median approval latency in milliseconds",
          "# TYPE sint_operator_approval_latency_p50_ms gauge",
          `sint_operator_approval_latency_p50_ms ${snapshot.approvals.latencyMs.p50Ms}`,
        ].join("\n"),
        [
          "# HELP sint_operator_intervention_rate Intervention count divided by policy decisions",
          "# TYPE sint_operator_intervention_rate gauge",
          `sint_operator_intervention_rate ${snapshot.intervention.rate}`,
        ].join("\n"),
      );
    }

    const body = sections.join("\n\n");

    return c.text(body, 200, {
      "Content-Type": "text/plain; version=0.0.4; charset=utf-8",
    });
  });

  app.get("/v1/operator/metrics", (c) => {
    if (!ctx) {
      return c.json({ error: "Operator metrics require a gateway context" }, 503);
    }
    return c.json(snapshotOperatorMetrics(ctx));
  });

  return app;
}
