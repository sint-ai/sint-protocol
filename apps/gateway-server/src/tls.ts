/**
 * SINT Gateway Server — classical TLS transport.
 *
 * In-process TLS uses Node's built-in HTTPS/TLS stack. This is classical
 * transport hardening (TLS 1.2+). It is not hybrid or post-quantum TLS, and
 * it is independent of capability-token signatures.
 *
 * @module @sint/gateway-server/tls
 */

import { readFileSync } from "node:fs";
import type { ServerOptions as HttpsServerOptions } from "node:https";
import type { SintConfig } from "./config.js";

const CLASSICAL_TLS12_CIPHERS = [
  "ECDHE-ECDSA-AES256-GCM-SHA384",
  "ECDHE-RSA-AES256-GCM-SHA384",
  "ECDHE-ECDSA-CHACHA20-POLY1305",
  "ECDHE-RSA-CHACHA20-POLY1305",
  "ECDHE-ECDSA-AES128-GCM-SHA256",
  "ECDHE-RSA-AES128-GCM-SHA256",
].join(":");

function readPem(name: string, path: string): string {
  let contents: string;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`${name} could not be read from ${path}: ${detail}`);
  }
  if (contents.trim().length === 0) {
    throw new Error(`${name} at ${path} is empty`);
  }
  return contents;
}

/**
 * Build HTTPS server options when TLS is configured.
 * Returns undefined when the gateway should keep the default HTTP listener.
 */
export function loadGatewayTlsServerOptions(
  config: Pick<
    SintConfig,
    "tlsCertPath" | "tlsKeyPath" | "tlsClientCaPath" | "tlsMinVersion" | "tlsProfile"
  >,
): HttpsServerOptions | undefined {
  if (config.tlsProfile !== "classic") {
    throw new Error(
      `SINT_TLS_PROFILE=${config.tlsProfile} is unsupported in-process and fails closed`,
    );
  }
  if (!config.tlsCertPath && !config.tlsKeyPath) {
    return undefined;
  }
  if (!config.tlsCertPath || !config.tlsKeyPath) {
    throw new Error("SINT_TLS_CERT and SINT_TLS_KEY must be set together");
  }

  const options: HttpsServerOptions = {
    cert: readPem("SINT_TLS_CERT", config.tlsCertPath),
    key: readPem("SINT_TLS_KEY", config.tlsKeyPath),
    minVersion: config.tlsMinVersion,
    honorCipherOrder: true,
    ciphers: CLASSICAL_TLS12_CIPHERS,
  };

  if (config.tlsClientCaPath) {
    options.ca = readPem("SINT_TLS_CLIENT_CA", config.tlsClientCaPath);
    options.requestCert = true;
    options.rejectUnauthorized = true;
  }

  return options;
}
