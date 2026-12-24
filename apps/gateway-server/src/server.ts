/**
 * SINT Gateway Server — Server factory.
 *
 * Creates a testable Hono app instance with all routes
 * and middleware configured. Supports in-memory and
 * persistent (PostgreSQL/Redis) storage backends.
 *
 * @module @sint/gateway-server/server
 */

import { Hono } from "hono";
import { createPersistedLedgerEmitter, restorePersistedLedger } from "./ledger-emitter.js";
import { CsmlEscalator } from "@pshkv/avatar";
import { RevocationStore, generateKeypair, getPublicKey, sign } from "@pshkv/gate-capability-tokens";
import { PolicyGateway, ApprovalQueue, DefaultSimulationEvidencePolicy } from "@pshkv/gate-policy-gateway";
import { LedgerWriter } from "@pshkv/gate-evidence-ledger";
import type {
  TokenStore,
  LedgerStore,
  CacheStore,
  RevocationBus,
  MissionManifestStore,
} from "@pshkv/persistence";
import {
  InMemoryTokenStore,
  InMemoryLedgerStore,
  InMemoryCache,
  InMemoryRevocationBus,
  InMemoryMissionManifestStore,
  PgTokenStore,
  PgLedgerStore,
  PgMissionManifestStore,
  getPool,
  ensurePgSchema,
  RedisCache,
  RedisRevocationBus,
} from "@pshkv/persistence";
import { ApprovalTier, type SintCapabilityToken, type SintHashAlgorithm } from "@pshkv/core";
import { createRedisClient } from "./redis-factory.js";
import { applyMiddleware } from "./middleware.js";
import { ed25519Auth, apiKeyAuth, rateLimit } from "./middleware/auth.js";
import { structuredLogging } from "./middleware/logging.js";
import { metricsMiddleware, metricsRoutes } from "./middleware/metrics.js";
import { wireApprovalAudit } from "./operator-metrics.js";
import { healthRoutes } from "./routes/health.js";
import { interceptRoutes } from "./routes/intercept.js";
import { tokenRoutes } from "./routes/tokens.js";
import { ledgerRoutes } from "./routes/ledger.js";
import { approvalRoutes } from "./routes/approvals.js";
import { discoveryRoutes } from "./routes/discovery.js";
import { economyRoutes, type EconomyRouteContext } from "./routes/economy.js";
import { a2aRoutes, type A2ARouteContext } from "./routes/a2a.js";
import { riskStreamRoutes, globalRiskBus } from "./routes/risk-stream.js";
import { memoryRoutes, type MemoryRouteContext } from "./routes/memory.js";
import { delegationRoutes, type DelegationRouteContext } from "./routes/delegations.js";
import { csmlRoutes, type CsmlRouteContext } from "./routes/csml.js";
import { registryRoutes, type RegistryRouteContext } from "./routes/registry.js";
import { missionAuthorityRoutes } from "./routes/mission-authority.js";
import { InMemoryRegistryStore } from "@pshkv/token-registry";
import type { SintConfig } from "./config.js";

/** Shared server state — injectable for testing. */
export interface ServerContext {
  readonly tokenStore: TokenStore;
  readonly revocationStore: RevocationStore;
  readonly ledger: LedgerWriter;
  readonly ledgerStore: LedgerStore;
  readonly appendEvent: ReturnType<typeof createPersistedLedgerEmitter>;
  readonly gateway: PolicyGateway;
  readonly approvalQueue: ApprovalQueue;
  readonly cache: CacheStore;
  readonly revocationBus: RevocationBus;
  readonly registryStore: InMemoryRegistryStore;
  readonly missionManifestStore: MissionManifestStore;
  readonly ledgerSigner: { readonly publicKey: string; readonly sign: (message: string) => string };
  readonly requireSignedApprovals?: boolean;
  readonly approvalOperatorKeys?: readonly string[];
  readonly backend: {
    readonly store: "memory" | "postgres";
    readonly cache: "memory" | "redis";
  };
  readonly readinessProbe: () => Promise<{
    ok: boolean;
    checks: {
      store: { ok: boolean; detail: string };
      cache: { ok: boolean; detail: string };
    };
  }>;
}

function createDefaultCsmlEscalator(ledger: LedgerWriter): CsmlEscalator {
  return new CsmlEscalator({
    queryEvents: async (agentId, windowSize) => {
      const byAgent = ledger.getAll().filter((event) => event.agentId === agentId);
      return byAgent.slice(Math.max(0, byAgent.length - windowSize));
    },
  });
}

/** Create a default server context with in-memory stores (testing/dev). */
export function createContext(options?: { readonly ledgerHashAlgorithm?: SintHashAlgorithm }): ServerContext {
  const ledgerKey = generateKeypair();
  const tokenStore = new InMemoryTokenStore();
  const revocationStore = new RevocationStore();
  const ledgerStore = new InMemoryLedgerStore();
  const ledger = new LedgerWriter(
    options?.ledgerHashAlgorithm !== undefined
      ? { hashAlgorithm: options.ledgerHashAlgorithm }
      : undefined,
  );
  const approvalQueue = new ApprovalQueue();
  const cache = new InMemoryCache();
  const revocationBus = new InMemoryRevocationBus();
  const registryStore = new InMemoryRegistryStore();
  const missionManifestStore = new InMemoryMissionManifestStore();

  const appendEvent = createPersistedLedgerEmitter(ledger, ledgerStore);
  const gateway = new PolicyGateway({
    resolveToken: async (id) => tokenStore.get(id),
    ...(process.env.SINT_TRUSTED_ISSUERS
      ? { trustedIssuers: process.env.SINT_TRUSTED_ISSUERS.split(",").map(value => value.trim()).filter(Boolean) }
      : {}),
    revocationStore,
    csmlEscalation: createDefaultCsmlEscalator(ledger),
    emitLedgerEvent: appendEvent,
  });

  // Wire revocation bus → local store sync
  revocationBus.subscribe((event) => {
    revocationStore.revoke(event.tokenId, event.reason, event.revokedBy);
  });

  return {
    tokenStore,
    revocationStore,
    ledger,
    ledgerStore,
    appendEvent,
    gateway,
    approvalQueue,
    cache,
    revocationBus,
    registryStore,
    missionManifestStore,
    ledgerSigner: { publicKey: ledgerKey.publicKey, sign: message => sign(ledgerKey.privateKey, message) },
    requireSignedApprovals: false,
    backend: { store: "memory", cache: "memory" },
    readinessProbe: async () => ({
      ok: true,
      checks: {
        store: { ok: true, detail: "in-memory store" },
        cache: { ok: true, detail: "in-memory cache" },
      },
    }),
  };
}

/**
 * Create a server context backed by PostgreSQL and optionally Redis.
 * Falls back to in-memory stores for any unconfigured backends.
 *
 * Redis integration:
 * - RedisCache: Distributed TTL cache for hot token lookups
 * - RedisRevocationBus: Pub/sub for <1s revocation propagation across nodes
 */
export async function createPersistentContext(config: SintConfig, redisNamespace?: string): Promise<ServerContext> {
  if (config.env === "production" && !config.simulationSignerKeys?.length) {
    throw new Error("SINT_SIMULATION_SIGNERS is required when SINT_ENV/NODE_ENV=production");
  }
  const ledgerPrivateKey = config.ledgerSigningKey ?? generateKeypair().privateKey;
  let tokenStore: TokenStore;
  let ledgerStore: LedgerStore;
  let cache: CacheStore;
  let revocationBus: RevocationBus;
  let missionManifestStore: MissionManifestStore;
  let storeProbe: () => Promise<{ ok: boolean; detail: string }> = async () => ({
    ok: true,
    detail: "in-memory store",
  });
  let cacheProbe: () => Promise<{ ok: boolean; detail: string }> = async () => ({
    ok: true,
    detail: "in-memory cache",
  });

  // ── Storage backend ──
  if (config.store === "postgres" && config.databaseUrl) {
    const pool = getPool({ connectionString: config.databaseUrl });
    await ensurePgSchema(pool);
    tokenStore = new PgTokenStore(pool);
    ledgerStore = new PgLedgerStore(pool);
    missionManifestStore = new PgMissionManifestStore(pool);
    storeProbe = async () => {
      try {
        await pool.query("SELECT 1");
        return { ok: true, detail: "postgres reachable" };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, detail: `postgres probe failed: ${message}` };
      }
    };
    console.log("[SINT] PostgreSQL schema verified");
  } else {
    tokenStore = new InMemoryTokenStore();
    ledgerStore = new InMemoryLedgerStore();
    missionManifestStore = new InMemoryMissionManifestStore();
  }

  // ── Cache + revocation bus backend ──
  if (config.cache === "redis" && config.redisUrl) {
    const redisPublisher = createRedisClient(config.redisUrl);
    const redisCacheClient = createRedisClient(config.redisUrl);
    // Fail-fast connectivity check so deploy issues surface at startup.
    await redisPublisher.ping();
    await redisCacheClient.ping();
    cache = new RedisCache(redisCacheClient, redisNamespace);
    const redisUrl = config.redisUrl;
    revocationBus = new RedisRevocationBus(
      redisPublisher,
      () => createRedisClient(redisUrl), // Subscriber needs its own connection
      redisNamespace,
    );
    cacheProbe = async () => {
      try {
        await redisCacheClient.ping();
        return { ok: true, detail: "redis reachable" };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        return { ok: false, detail: `redis probe failed: ${message}` };
      }
    };
    console.log("[SINT] Redis cache + revocation bus connected");
  } else {
    cache = new InMemoryCache();
    revocationBus = new InMemoryRevocationBus();
  }

  const revocationStore = new RevocationStore();
  const ledgerHashAlgorithm = config.ledgerHashAlgorithm ?? "sha256";
  const restoredLedger = await restorePersistedLedger(ledgerStore, ledgerHashAlgorithm);
  const ledger = restoredLedger.ok
    ? restoredLedger.value
    : new LedgerWriter({ hashAlgorithm: ledgerHashAlgorithm });
  const appendEvent = createPersistedLedgerEmitter(ledger, ledgerStore,
    restoredLedger.ok ? undefined : restoredLedger.error);
  // Pub/sub only reaches live subscribers. Restore durable revocations before
  // serving any request, including a lookup satisfied by a warm Redis cache.
  for (const event of ledger.getAll()) {
    if (event.eventType === "agent.capability.revoked" && event.tokenId) {
      revocationStore.revoke(event.tokenId, String(event.payload["reason"]), String(event.payload["revokedBy"]));
    }
  }
  const approvalQueue = new ApprovalQueue();

  const gateway = new PolicyGateway({
    resolveToken: async (id) => {
      // Check cache first for hot token lookups
      const cached = await cache.get<SintCapabilityToken>(`token:${id}`);
      if (cached) return cached;
      const token = await tokenStore.get(id);
      if (token) {
        // Cache for 60s — tokens are validated every request anyway
        await cache.set(`token:${id}`, token, 60_000);
      }
      return token;
    },
    revocationStore,
    ...(config.trustedIssuers?.length ? { trustedIssuers: config.trustedIssuers } : {}),
    ...(config.simulationSignerKeys?.length ? {
      simulationEvidencePolicy: new DefaultSimulationEvidencePolicy({
        trustedSignerKeys: config.simulationSignerKeys,
        tierRequirements: {
          [ApprovalTier.T2_ACT]: { minEvidenceGrade: "deterministic" },
          [ApprovalTier.T3_COMMIT]: { minEvidenceGrade: "deterministic" },
        },
      }),
    } : {}),
    csmlEscalation: createDefaultCsmlEscalator(ledger),
    emitLedgerEvent: appendEvent,
  });

  // Wire revocation bus: when any node revokes a token, all nodes update their local store
  revocationBus.subscribe((event) => {
    revocationStore.revoke(event.tokenId, event.reason, event.revokedBy);
    // Invalidate cached token on revocation
    cache.delete(`token:${event.tokenId}`).catch(() => {});
  });

  const registryStore = new InMemoryRegistryStore();
  return {
    tokenStore,
    revocationStore,
    ledger,
    ledgerStore,
    appendEvent,
    gateway,
    approvalQueue,
    cache,
    revocationBus,
    registryStore,
    missionManifestStore,
    ledgerSigner: { publicKey: getPublicKey(ledgerPrivateKey), sign: message => sign(ledgerPrivateKey, message) },
    requireSignedApprovals: config.env === "production",
    approvalOperatorKeys: config.approvalOperatorKeys,
    backend: { store: config.store, cache: config.cache },
    readinessProbe: async () => {
      const [storeCheck, cacheCheck] = await Promise.all([storeProbe(), cacheProbe()]);
      const failure = appendEvent.failure();
      return {
        ok: !failure && storeCheck.ok && cacheCheck.ok,
        checks: {
          store: failure ? { ok: false, detail: failure } : storeCheck,
          cache: cacheCheck,
        },
      };
    },
  };
}

/** Server configuration options. */
export interface ServerOptions {
  /** API key for admin endpoints. If unset, admin auth is disabled (dev mode). */
  apiKey?: string;
  /** Enable Ed25519 request signing on agent endpoints. Default: false. */
  requireSignatures?: boolean;
  /** Rate limit: max requests per window. Default: 100. */
  rateLimitMax?: number;
  /** Rate limit: window duration in ms. Default: 60000. */
  rateLimitWindowMs?: number;
  /** Optional economy route context for balance/budget/trust endpoints. */
  economyContext?: EconomyRouteContext;
  /** Optional A2A route context — mounts /v1/a2a when configured. */
  a2aContext?: A2ARouteContext;
  /** Optional memory route context — mounts /v1/memory when configured. */
  memoryContext?: MemoryRouteContext;
  /** Optional delegation route context — mounts /v1/delegations when configured. */
  delegationContext?: DelegationRouteContext;
  /** Optional CSML route context — mounts /v1/csml when configured. */
  csmlContext?: CsmlRouteContext;
  /** Optional registry route context — mounts /v1/registry when configured. */
  registryContext?: RegistryRouteContext;
}

/** Create a fully configured Hono app. */
export function createApp(ctx?: ServerContext, opts?: ServerOptions): Hono {
  const context = ctx ?? createContext();
  const options = opts ?? {};
  const app = new Hono();

  applyMiddleware(app);

  // Logging & metrics
  app.use("*", structuredLogging());
  app.use("*", metricsMiddleware());

  // Auth middleware (opt-in per config)
  if (options.requireSignatures) {
    app.use("*", ed25519Auth());
  }
  if (options.apiKey) {
    app.use("*", apiKeyAuth(options.apiKey));
  }
  app.use("*", rateLimit(options.rateLimitMax, options.rateLimitWindowMs));

  app.route("", healthRoutes(context));
  app.route("", interceptRoutes(context));
  app.route("", tokenRoutes(context));
  app.route("", ledgerRoutes(context));
  app.route("", approvalRoutes(context));
  app.route("", discoveryRoutes());
  wireApprovalAudit(context);
  app.route("", metricsRoutes(context));
  app.route("", riskStreamRoutes(context, globalRiskBus));
  app.route("", missionAuthorityRoutes(context));

  // Economy routes (optional — only when economy context is configured)
  if (options.economyContext) {
    app.route("", economyRoutes(options.economyContext));
  }

  // A2A routes (optional — only when A2A context is configured)
  if (options.a2aContext) {
    app.route("", a2aRoutes(options.a2aContext));
  }

  // Memory routes (optional — only when memory bank is configured)
  if (options.memoryContext) {
    app.route("", memoryRoutes(options.memoryContext));
  }

  // Delegation routes (optional — only when delegation tree is configured)
  if (options.delegationContext) {
    app.route("", delegationRoutes(options.delegationContext));
  }

  // CSML routes (optional — requires server context for ledger access)
  if (options.csmlContext) {
    app.route("", csmlRoutes(options.csmlContext));
  }

  // Registry routes — always mount with default in-memory store from context
  app.route("/v1/registry", registryRoutes(options.registryContext ?? { registryStore: context.registryStore }));

  return app;
}
