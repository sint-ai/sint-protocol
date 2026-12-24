/**
 * Gateway classical TLS transport tests for post-quantum Gate 5.
 *
 * In-process TLS is classical TLS 1.2+. Hybrid/PQ TLS profiles fail closed.
 * These tests do not claim post-quantum TLS or external certification.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import tls from "node:tls";
import { serve } from "@hono/node-server";
import { afterEach, describe, expect, it } from "vitest";
import { loadConfig } from "../src/config.js";
import { createApp, createContext } from "../src/server.js";
import { loadGatewayTlsServerOptions } from "../src/tls.js";

const servers: Array<{ close: () => Promise<void> }> = [];

afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
});

function openssl(args: string[], cwd: string): void {
  const result = spawnSync("openssl", args, { cwd, encoding: "utf8" });
  if (result.status !== 0) {
    throw new Error(result.stderr || result.stdout || "openssl failed");
  }
}

function materials() {
  const dir = mkdtempSync(join(tmpdir(), "sint-gateway-tls-"));
  writeFileSync(join(dir, "ca.cnf"), `
[req]
distinguished_name = dn
x509_extensions = ext
prompt = no
[dn]
CN = sint-gateway-test-ca
[ext]
basicConstraints = critical,CA:TRUE
keyUsage = critical,keyCertSign,cRLSign
`);
  writeFileSync(join(dir, "server.cnf"), `
[req]
distinguished_name = dn
req_extensions = ext
prompt = no
[dn]
CN = localhost
[ext]
subjectAltName = DNS:localhost,IP:127.0.0.1
basicConstraints = CA:FALSE
`);
  writeFileSync(join(dir, "client.cnf"), `
[req]
distinguished_name = dn
req_extensions = ext
prompt = no
[dn]
CN = sint-gateway-client
[ext]
basicConstraints = CA:FALSE
extendedKeyUsage = clientAuth
`);
  openssl(["genrsa", "-out", "ca.key", "2048"], dir);
  openssl(["req", "-new", "-x509", "-key", "ca.key", "-out", "ca.crt", "-days", "1", "-config", "ca.cnf"], dir);
  openssl(["genrsa", "-out", "server.key", "2048"], dir);
  openssl(["req", "-new", "-key", "server.key", "-out", "server.csr", "-config", "server.cnf"], dir);
  openssl([
    "x509", "-req", "-in", "server.csr", "-CA", "ca.crt", "-CAkey", "ca.key",
    "-CAcreateserial", "-out", "server.crt", "-days", "1",
    "-extfile", "server.cnf", "-extensions", "ext",
  ], dir);
  openssl(["genrsa", "-out", "client.key", "2048"], dir);
  openssl(["req", "-new", "-key", "client.key", "-out", "client.csr", "-config", "client.cnf"], dir);
  openssl([
    "x509", "-req", "-in", "client.csr", "-CA", "ca.crt", "-CAkey", "ca.key",
    "-CAcreateserial", "-out", "client.crt", "-days", "1",
    "-extfile", "client.cnf", "-extensions", "ext",
  ], dir);
  return {
    certPath: join(dir, "server.crt"),
    keyPath: join(dir, "server.key"),
    caPath: join(dir, "ca.crt"),
    clientCertPath: join(dir, "client.crt"),
    clientKeyPath: join(dir, "client.key"),
  };
}

function listenHttps(options: https.ServerOptions): Promise<{ port: number }> {
  const app = createApp(createContext());
  const server = serve({
    fetch: app.fetch,
    hostname: "127.0.0.1",
    port: 0,
    createServer: https.createServer,
    serverOptions: options,
  });
  servers.push({
    close: () =>
      new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  });
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    const finish = (): void => {
      const address = server.address();
      if (address === null || typeof address === "string") {
        reject(new Error("TLS gateway did not bind a TCP port"));
        return;
      }
      resolve({ port: address.port });
    };
    if (server.listening) finish();
    else server.once("listening", finish);
  });
}

function httpsGet(
  port: number,
  options: https.RequestOptions = {},
): Promise<{ status: number; body: string; headers: http.IncomingHttpHeaders }> {
  return new Promise((resolve, reject) => {
    const request = https.request(
      {
        host: "127.0.0.1",
        port,
        path: "/v1/health",
        method: "GET",
        rejectUnauthorized: false,
        ...options,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk) => {
          chunks.push(typeof chunk === "string" ? Buffer.from(chunk) : chunk);
        });
        response.on("end", () => {
          resolve({
            status: response.statusCode ?? 0,
            body: Buffer.concat(chunks).toString("utf8"),
            headers: response.headers,
          });
        });
      },
    );
    request.on("error", reject);
    request.end();
  });
}

describe("gateway classical TLS transport", () => {
  it("returns undefined TLS options when certificates are unset", () => {
    expect(loadGatewayTlsServerOptions({
      tlsMinVersion: "TLSv1.2",
      tlsProfile: "classic",
    })).toBeUndefined();
  });

  it("fails closed when a configured certificate file is missing", () => {
    expect(() => loadGatewayTlsServerOptions({
      tlsCertPath: "/tmp/sint-missing-gateway.crt",
      tlsKeyPath: "/tmp/sint-missing-gateway.key",
      tlsMinVersion: "TLSv1.2",
      tlsProfile: "classic",
    })).toThrow("SINT_TLS_CERT could not be read");
  });

  it("serves /v1/health over TLS 1.2+ and sends HSTS", async () => {
    const files = materials();
    const options = loadGatewayTlsServerOptions({
      tlsCertPath: files.certPath,
      tlsKeyPath: files.keyPath,
      tlsMinVersion: "TLSv1.2",
      tlsProfile: "classic",
    });
    expect(options).toBeDefined();
    const { port } = await listenHttps(options!);

    const tls13 = await httpsGet(port, { minVersion: "TLSv1.3", maxVersion: "TLSv1.3" });
    expect(tls13.status).toBe(200);
    expect(tls13.body).toContain("ok");
    expect(tls13.headers["strict-transport-security"]).toBe("max-age=31536000; includeSubDomains");

    const tls12 = await httpsGet(port, { minVersion: "TLSv1.2", maxVersion: "TLSv1.2" });
    expect(tls12.status).toBe(200);
  });

  it("rejects TLS 1.1 handshakes", async () => {
    const files = materials();
    const options = loadGatewayTlsServerOptions({
      tlsCertPath: files.certPath,
      tlsKeyPath: files.keyPath,
      tlsMinVersion: "TLSv1.2",
      tlsProfile: "classic",
    });
    const { port } = await listenHttps(options!);

    await expect(new Promise((resolve, reject) => {
      const socket = tls.connect({
        host: "127.0.0.1",
        port,
        rejectUnauthorized: false,
        minVersion: "TLSv1.1",
        maxVersion: "TLSv1.1",
      }, () => {
        socket.end();
        resolve("connected");
      });
      socket.on("error", reject);
    })).rejects.toThrow();
  });

  it("rejects a mutual-TLS handshake that presents no client certificate", async () => {
    const files = materials();
    const options = loadGatewayTlsServerOptions({
      tlsCertPath: files.certPath,
      tlsKeyPath: files.keyPath,
      tlsClientCaPath: files.caPath,
      tlsMinVersion: "TLSv1.2",
      tlsProfile: "classic",
    });
    const { port } = await listenHttps(options!);

    const ca = readFileSync(files.caPath);
    await expect(httpsGet(port, { ca, rejectUnauthorized: true })).rejects.toThrow();

    const authorized = await httpsGet(port, {
      ca,
      cert: readFileSync(files.clientCertPath),
      key: readFileSync(files.clientKeyPath),
      rejectUnauthorized: true,
    });
    expect(authorized.status).toBe(200);
  });

  it("keeps unconfigured PQ TLS profiles fail-closed at config load", () => {
    const original = process.env.SINT_TLS_PROFILE;
    process.env.SINT_TLS_PROFILE = "hybrid-experiment";
    try {
      expect(() => loadConfig()).toThrow("fails closed");
    } finally {
      if (original === undefined) delete process.env.SINT_TLS_PROFILE;
      else process.env.SINT_TLS_PROFILE = original;
    }
  });
});
