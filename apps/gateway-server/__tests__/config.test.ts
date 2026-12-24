/**
 * SINT Gateway Server — Configuration tests.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { loadConfig } from "../src/config.js";

describe("Configuration", () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    // Clear all SINT env vars
    delete process.env.SINT_PORT;
    delete process.env.SINT_ENV;
    delete process.env.NODE_ENV;
    delete process.env.SINT_STORE;
    delete process.env.SINT_CACHE;
    delete process.env.DATABASE_URL;
    delete process.env.REDIS_URL;
    delete process.env.SINT_API_KEY;
    delete process.env.SINT_REQUIRE_SIGNATURES;
    delete process.env.SINT_RATE_LIMIT;
    delete process.env.SINT_WS_ALLOW_QUERY_API_KEY;
    delete process.env.SINT_TRUSTED_ISSUERS;
    delete process.env.SINT_LEDGER_SIGNING_KEY;
    delete process.env.SINT_LEDGER_HASH_ALGORITHM;
    delete process.env.SINT_APPROVAL_OPERATOR_KEYS;
    delete process.env.SINT_SIMULATION_SIGNERS;
    delete process.env.SINT_TLS_CERT;
    delete process.env.SINT_TLS_KEY;
    delete process.env.SINT_TLS_CLIENT_CA;
    delete process.env.SINT_TLS_MIN_VERSION;
    delete process.env.SINT_TLS_PROFILE;
    delete process.env.SINT_REQUIRE_TLS;
  });

  afterEach(() => {
    process.env = { ...originalEnv };
  });

  it("loads defaults when no env vars set", () => {
    const config = loadConfig();
    expect(config.env).toBe("development");
    expect(config.port).toBe(3100);
    expect(config.store).toBe("memory");
    expect(config.cache).toBe("memory");
    expect(config.requireSignatures).toBe(false);
    expect(config.rateLimitMax).toBe(100);
    expect(config.wsAllowQueryApiKey).toBe(true);
    expect(config.apiKey).toBeUndefined();
    expect(config.ledgerHashAlgorithm).toBe("sha256");
    expect(config.tlsMinVersion).toBe("TLSv1.2");
    expect(config.tlsProfile).toBe("classic");
    expect(config.requireTls).toBe(false);
    expect(config.tlsCertPath).toBeUndefined();
  });

  it("fails closed when only one TLS credential path is set", () => {
    process.env.SINT_TLS_CERT = "/tmp/gateway.crt";
    expect(() => loadConfig()).toThrow("SINT_TLS_CERT and SINT_TLS_KEY must be set together");
  });

  it("fails closed when client CA is set without server TLS credentials", () => {
    process.env.SINT_TLS_CLIENT_CA = "/tmp/client-ca.crt";
    expect(() => loadConfig()).toThrow("SINT_TLS_CLIENT_CA requires SINT_TLS_CERT and SINT_TLS_KEY");
  });

  it("fails closed when TLS is required without certificates", () => {
    process.env.SINT_REQUIRE_TLS = "true";
    expect(() => loadConfig()).toThrow("SINT_REQUIRE_TLS=true requires SINT_TLS_CERT and SINT_TLS_KEY");
  });

  it("fails closed on an unsupported TLS minimum version", () => {
    process.env.SINT_TLS_MIN_VERSION = "TLSv1.1";
    expect(() => loadConfig()).toThrow('SINT_TLS_MIN_VERSION must be "TLSv1.2" or "TLSv1.3"');
  });

  it("fails closed for in-process hybrid or PQ TLS experiment profiles", () => {
    process.env.SINT_TLS_PROFILE = "hybrid-experiment";
    expect(() => loadConfig()).toThrow("SINT_TLS_PROFILE=hybrid-experiment is unsupported in-process and fails closed");

    process.env.SINT_TLS_PROFILE = "pq-experiment";
    expect(() => loadConfig()).toThrow("SINT_TLS_PROFILE=pq-experiment is unsupported in-process and fails closed");
  });

  it("accepts classical TLS credential paths", () => {
    process.env.SINT_TLS_CERT = "/tmp/gateway.crt";
    process.env.SINT_TLS_KEY = "/tmp/gateway.key";
    process.env.SINT_TLS_MIN_VERSION = "TLSv1.3";
    const config = loadConfig();
    expect(config.tlsCertPath).toBe("/tmp/gateway.crt");
    expect(config.tlsKeyPath).toBe("/tmp/gateway.key");
    expect(config.tlsMinVersion).toBe("TLSv1.3");
    expect(config.tlsProfile).toBe("classic");
  });

  it("accepts a stronger ledger hash algorithm", () => {
    process.env.SINT_LEDGER_HASH_ALGORITHM = "sha512";
    expect(loadConfig().ledgerHashAlgorithm).toBe("sha512");
  });

  it("fails closed on an unsupported ledger hash algorithm", () => {
    process.env.SINT_LEDGER_HASH_ALGORITHM = "md5";
    expect(() => loadConfig()).toThrow('SINT_LEDGER_HASH_ALGORITHM must be "sha256", "sha384", or "sha512"');
  });

  it("reads env var overrides", () => {
    process.env.SINT_ENV = "test";
    process.env.SINT_PORT = "8080";
    process.env.SINT_API_KEY = "my-key";
    process.env.SINT_REQUIRE_SIGNATURES = "true";
    process.env.SINT_RATE_LIMIT = "50";
    process.env.SINT_WS_ALLOW_QUERY_API_KEY = "false";

    const config = loadConfig();
    expect(config.env).toBe("test");
    expect(config.port).toBe(8080);
    expect(config.apiKey).toBe("my-key");
    expect(config.requireSignatures).toBe(true);
    expect(config.rateLimitMax).toBe(50);
    expect(config.wsAllowQueryApiKey).toBe(false);
  });

  it("throws when SINT_STORE=postgres without DATABASE_URL", () => {
    process.env.SINT_STORE = "postgres";
    expect(() => loadConfig()).toThrow("DATABASE_URL is required");
  });

  it("throws when SINT_CACHE=redis without REDIS_URL", () => {
    process.env.SINT_CACHE = "redis";
    expect(() => loadConfig()).toThrow("REDIS_URL is required");
  });

  it("throws on invalid numeric env vars", () => {
    process.env.SINT_PORT = "0";
    expect(() => loadConfig()).toThrow("SINT_PORT must be a positive integer");

    process.env.SINT_PORT = "3100";
    process.env.SINT_RATE_LIMIT = "abc";
    expect(() => loadConfig()).toThrow("SINT_RATE_LIMIT must be a positive integer");
  });

  it("throws on invalid boolean env vars", () => {
    process.env.SINT_REQUIRE_SIGNATURES = "yes";
    expect(() => loadConfig()).toThrow('SINT_REQUIRE_SIGNATURES must be "true" or "false"');
  });

  it("requires durable stores and auth hardening in production", () => {
    process.env.SINT_ENV = "production";
    expect(() => loadConfig()).toThrow("SINT_STORE=postgres is required");

    process.env.SINT_STORE = "postgres";
    process.env.DATABASE_URL = "postgresql://localhost:5432/sint";
    expect(() => loadConfig()).toThrow("SINT_CACHE=redis is required");

    process.env.SINT_CACHE = "redis";
    process.env.REDIS_URL = "redis://localhost:6379";
    expect(() => loadConfig()).toThrow("SINT_API_KEY is required");

    process.env.SINT_API_KEY = "prod-key";
    expect(() => loadConfig()).toThrow("SINT_REQUIRE_SIGNATURES=true is required");

    process.env.SINT_REQUIRE_SIGNATURES = "true";
    expect(() => loadConfig()).toThrow("SINT_WS_ALLOW_QUERY_API_KEY=false is required");

    process.env.SINT_WS_ALLOW_QUERY_API_KEY = "false";
    expect(() => loadConfig()).toThrow("SINT_TRUSTED_ISSUERS is required");
    process.env.SINT_TRUSTED_ISSUERS = "a".repeat(64);
    expect(() => loadConfig()).toThrow("SINT_LEDGER_SIGNING_KEY is required");
    process.env.SINT_LEDGER_SIGNING_KEY = "c".repeat(64);
    expect(() => loadConfig()).toThrow("SINT_APPROVAL_OPERATOR_KEYS is required");
    process.env.SINT_APPROVAL_OPERATOR_KEYS = "d".repeat(64);
    expect(() => loadConfig()).toThrow("SINT_SIMULATION_SIGNERS is required");
    process.env.SINT_SIMULATION_SIGNERS = "e".repeat(64);
    expect(loadConfig().trustedIssuers).toEqual(["a".repeat(64)]);
  });

  it("accepts hardened production config", () => {
    process.env.NODE_ENV = "production";
    process.env.SINT_STORE = "postgres";
    process.env.SINT_CACHE = "redis";
    process.env.DATABASE_URL = "postgresql://localhost:5432/sint";
    process.env.REDIS_URL = "redis://localhost:6379";
    process.env.SINT_API_KEY = "prod-key";
    process.env.SINT_REQUIRE_SIGNATURES = "true";
    process.env.SINT_WS_ALLOW_QUERY_API_KEY = "false";
    process.env.SINT_TRUSTED_ISSUERS = "b".repeat(64);
    process.env.SINT_LEDGER_SIGNING_KEY = "c".repeat(64);
    process.env.SINT_APPROVAL_OPERATOR_KEYS = "d".repeat(64);
    process.env.SINT_SIMULATION_SIGNERS = "e".repeat(64);

    const config = loadConfig();
    expect(config.env).toBe("production");
    expect(config.store).toBe("postgres");
    expect(config.cache).toBe("redis");
    expect(config.apiKey).toBe("prod-key");
    expect(config.requireSignatures).toBe(true);
    expect(config.wsAllowQueryApiKey).toBe(false);
    expect(config.simulationSignerKeys).toEqual(["e".repeat(64)]);
  });

  it("rejects malformed simulation signer keys", () => {
    process.env.SINT_SIMULATION_SIGNERS = "not-a-public-key";
    expect(() => loadConfig()).toThrow("SINT_SIMULATION_SIGNERS must contain comma-separated Ed25519 public keys");
  });

  it("accepts postgres config with DATABASE_URL", () => {
    process.env.SINT_STORE = "postgres";
    process.env.DATABASE_URL = "postgresql://localhost:5432/sint";
    const config = loadConfig();
    expect(config.store).toBe("postgres");
    expect(config.databaseUrl).toBe("postgresql://localhost:5432/sint");
  });

  it("accepts redis config with REDIS_URL", () => {
    process.env.SINT_CACHE = "redis";
    process.env.REDIS_URL = "redis://localhost:6379";
    const config = loadConfig();
    expect(config.cache).toBe("redis");
    expect(config.redisUrl).toBe("redis://localhost:6379");
  });
});
