import { fork, type ChildProcess } from "node:child_process";
import { once } from "node:events";
import { afterAll, assert, describe, expect, it } from "vitest";
import { generateKeypair, generateUUIDv7, nowISO8601, sign, verify } from "@pshkv/gate-capability-tokens";
import { verifyProofReceipt } from "@pshkv/gate-evidence-ledger";
import { closePool, getPool, PgLedgerStore, PgTokenStore, RedisCache } from "@pshkv/persistence";
import { Redis } from "ioredis";

const schema = "http_restart_" + generateUUIDv7().replaceAll("-", "");
const issuer = generateKeypair();
const agent = generateKeypair();
const ledger = generateKeypair();
const apiKey = generateKeypair().privateKey;
let child: ChildProcess | undefined;
let origin: string;
let created = false;
let redis: Redis | undefined;
let cache: RedisCache | undefined;

async function stop() {
  if (child && child.exitCode === null && !child.signalCode) {
    const exited = once(child, "exit");
    child.kill("SIGKILL");
    await exited;
  }
  child = undefined;
}

async function restart(databaseUrl: string) {
  await stop();
  child = fork(new URL("./fixtures/http-gateway.mjs", import.meta.url), [], {
    execArgv: [], stdio: ["ignore", "ignore", "ignore", "ipc"],
    env: {
      PATH: process.env.PATH, DATABASE_URL: databaseUrl, REDIS_URL: process.env.REDIS_URL,
      TEST_NAMESPACE: schema, SINT_ENV: "production", SINT_STORE: "postgres", SINT_CACHE: "redis",
      SINT_API_KEY: apiKey, SINT_REQUIRE_SIGNATURES: "true", SINT_WS_ALLOW_QUERY_API_KEY: "false",
      SINT_TRUSTED_ISSUERS: issuer.publicKey, SINT_LEDGER_SIGNING_KEY: ledger.privateKey,
      SINT_APPROVAL_OPERATOR_KEYS: generateKeypair().publicKey,
      SINT_SIMULATION_SIGNERS: generateKeypair().publicKey,
    },
  });
  const port = await Promise.race([
    once(child, "message").then(([value]) => value),
    once(child, "exit").then(() => undefined),
  ]);
  assert(typeof port === "number", "Production gateway failed to start");
  origin = `http://127.0.0.1:${port}`;
  expect(await request("/v1/ready")).toMatchObject({
    status: "ready", backend: { store: "postgres", cache: "redis" },
  });
}

async function request(path: string, data?: object, status = 200) {
  const body = JSON.stringify(data);
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (path === "/v1/intercept") {
    headers["Ed25519-Signature"] = agent.publicKey + ":" + sign(agent.privateKey, body);
  } else {
    headers["X-API-Key"] = apiKey;
  }
  const response = await fetch(origin + path, {
    headers, method: body ? "POST" : "GET", body, redirect: "error", signal: AbortSignal.timeout(5000),
  });
  expect(response.status, path).toBe(status);
  return response.json();
}

describe.skipIf(!process.env.DATABASE_URL || !process.env.REDIS_URL)("production HTTP restart", () => {
  afterAll(async () => {
    await stop();
    await cache?.clear();
    redis?.disconnect();
    if (created) {
      await getPool({ connectionString: process.env.DATABASE_URL! }).query(`DROP SCHEMA ${schema} CASCADE`);
    }
    await closePool();
  });

  it("recovers signed decisions and revocation through two cold restarts", async () => {
    const url = new URL(process.env.DATABASE_URL!);
    url.searchParams.set("options", `-csearch_path=${schema}`);
    const pool = getPool({ connectionString: url.href });
    await pool.query(`CREATE SCHEMA ${schema}`);
    created = true;
    const store = new PgLedgerStore(pool);
    redis = new Redis(process.env.REDIS_URL!);
    cache = new RedisCache(redis, schema);
    await restart(url.href);
    const resource = "mcp://filesystem/readFile";
    const unsigned = await fetch(origin + "/v1/intercept", { method: "POST", body: "{}" });
    expect(unsigned.status).toBe(401);
    const { tokenId } = await request("/v1/tokens", {
      request: {
        issuer: issuer.publicKey, subject: agent.publicKey, resource, actions: ["call"],
        constraints: {}, delegationChain: { parentTokenId: null, depth: 0, attenuated: false },
        expiresAt: new Date(Date.now() + 600_000).toISOString(), revocable: true,
      },
      privateKey: issuer.privateKey,
    }, 201);
    expect((await new PgTokenStore(pool).get(tokenId))?.subject).toBe(agent.publicKey);
    const intercept = () => request("/v1/intercept", {
      requestId: generateUUIDv7(), timestamp: nowISO8601(), agentId: agent.publicKey,
      tokenId, resource, action: "call", params: { path: "/sint/readiness.json" },
    });
    expect((await intercept()).action).toBe("allow");
    const events = await store.query({});
    expect(events.map(event => event.eventType)).toEqual(expect.arrayContaining([
      "agent.capability.granted", "policy.evaluated", "request.received", "risk.score.computed",
    ]));
    const allowed = events.find(event => event.eventType === "policy.evaluated");
    assert(allowed && allowed.payload["decision"] === "allow");
    const key = "token:" + tokenId;
    expect(await cache.get(key)).toBeDefined();
    await cache.delete(key);
    await restart(url.href);
    const proof = await request(`/v1/ledger/${allowed.eventId}/proof`);
    expect(proof.proofValid).toBe(true);
    expect(proof.signedReceipt.signerPublicKey).toBe(ledger.publicKey);
    expect(proof.signedReceipt.eventHash).toBe(allowed.hash);
    expect(verifyProofReceipt(proof.signedReceipt, verify)).toBe(true);
    expect((await intercept()).action).toBe("allow");
    const warm = await cache.get(key);
    assert(warm);
    await request("/v1/tokens/revoke", { tokenId, reason: "restart check", revokedBy: issuer.publicKey });
    expect(await cache.get(key)).toBeUndefined();
    // Cached token bytes cannot undo a committed revocation at startup.
    await cache.set(key, warm, 60_000);
    await restart(url.href);
    expect(await intercept()).toMatchObject({ action: "deny", denial: { policyViolated: "TOKEN_REVOKED" } });
    expect(await store.verifyChain()).toBe(true);
    expect((await store.query({ eventType: "agent.capability.revoked" })).length).toBe(1);
    expect((await store.query({ eventType: "policy.evaluated" })).at(-1)?.payload["decision"]).toBe("deny");
  }, 30_000);
});
