/**
 * Operator metrics strip — decisions, safe stops, lineage, approval latency,
 * and intervention rate from GET /v1/operator/metrics.
 */

import { useEffect, useState } from "react";

export interface OperatorMetricsView {
  readonly decisions: {
    readonly allow: number;
    readonly deny: number;
    readonly escalate: number;
    readonly total: number;
  };
  readonly verifyFailures: { readonly total: number };
  readonly safeStops: { readonly total: number };
  readonly lineage: { readonly verified: number; readonly denied: number };
  readonly approvals: {
    readonly pending: number;
    readonly latencyMs: { readonly p50Ms: number };
  };
  readonly intervention: { readonly rate: number };
}

interface OperatorMetricsStripProps {
  readonly gatewayUrl: string;
  readonly metrics?: OperatorMetricsView | null;
}

function formatRate(rate: number): string {
  return `${(rate * 100).toFixed(1)}%`;
}

export function OperatorMetricsStrip({ gatewayUrl, metrics: provided }: OperatorMetricsStripProps) {
  const [metrics, setMetrics] = useState<OperatorMetricsView | null>(provided ?? null);

  useEffect(() => {
    if (provided !== undefined) {
      setMetrics(provided);
      return;
    }

    let cancelled = false;
    const load = async () => {
      try {
        const apiKey = typeof localStorage === "undefined" ? "" : (localStorage.getItem("sint_api_key") ?? "");
        const response = await fetch(`${gatewayUrl.replace(/\/$/, "")}/v1/operator/metrics`, {
          headers: apiKey ? { "X-API-Key": apiKey } : {},
        });
        if (!response.ok) return;
        const body = (await response.json()) as OperatorMetricsView;
        if (!cancelled) setMetrics(body);
      } catch {
        // Keep the last successful snapshot; the HUD remains usable without metrics.
      }
    };

    void load();
    const timer = setInterval(() => {
      void load();
    }, 5_000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [gatewayUrl, provided]);

  if (!metrics) {
    return (
      <div aria-label="Operator metrics" style={stripStyle}>
        <span style={{ color: "#8896b0" }}>Operator metrics unavailable</span>
      </div>
    );
  }

  return (
    <div aria-label="Operator metrics" style={stripStyle}>
      <Metric label="Allow" value={metrics.decisions.allow} />
      <Metric label="Deny" value={metrics.decisions.deny} />
      <Metric label="Escalate" value={metrics.decisions.escalate} />
      <Metric label="Verify fail" value={metrics.verifyFailures.total} />
      <Metric label="Safe stops" value={metrics.safeStops.total} />
      <Metric label="Lineage" value={`${metrics.lineage.verified}/${metrics.lineage.denied}`} />
      <Metric label="Approval p50" value={`${metrics.approvals.latencyMs.p50Ms} ms`} />
      <Metric label="Intervention" value={formatRate(metrics.intervention.rate)} />
    </div>
  );
}

function Metric({ label, value }: { readonly label: string; readonly value: string | number }) {
  return (
    <span style={{ display: "flex", gap: "6px", alignItems: "baseline" }}>
      <span style={{ color: "#8896b0" }}>{label}</span>
      <span style={{ color: "#c0cce0", fontWeight: 700 }}>{value}</span>
    </span>
  );
}

const stripStyle = {
  display: "flex",
  alignItems: "center",
  gap: "16px",
  minHeight: "32px",
  padding: "0 16px",
  background: "#0a0e1a",
  borderBottom: "1px solid #1a2040",
  fontFamily: "'JetBrains Mono', 'Fira Code', monospace",
  fontSize: "0.72rem",
} as const;
