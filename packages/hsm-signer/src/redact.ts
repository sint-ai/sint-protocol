/**
 * Secret redaction for HSM configuration, errors, and logs.
 *
 * PIN, password, private key, and credential values are replaced before
 * any diagnostic leaves this package.
 */

const SECRET_KEY_PATTERN =
  /(pin|password|passwd|secret|private|credential|token|passphrase|api[_-]?key)/i;

const HEX_SECRET_PATTERN = /\b[0-9a-f]{64,}\b/gi;

export function isSecretKey(key: string): boolean {
  return SECRET_KEY_PATTERN.test(key);
}

export function redactSecrets<T>(value: T, extraSecrets: readonly string[] = []): T {
  return redactValue(value, extraSecrets) as T;
}

function redactValue(value: unknown, extraSecrets: readonly string[]): unknown {
  if (typeof value === "string") {
    return redactString(value, extraSecrets);
  }
  if (Array.isArray(value)) {
    return value.map((entry) => redactValue(entry, extraSecrets));
  }
  if (value && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value)) {
      output[key] = isSecretKey(key) ? "[REDACTED]" : redactValue(entry, extraSecrets);
    }
    return output;
  }
  return value;
}

export function redactString(
  value: string,
  extraSecrets: readonly string[] = [],
): string {
  let output = value.replace(HEX_SECRET_PATTERN, "[REDACTED]");
  for (const secret of extraSecrets) {
    if (secret.length === 0) continue;
    output = output.split(secret).join("[REDACTED]");
  }
  return output;
}

export function sanitizeErrorMessage(
  message: string,
  extraSecrets: readonly string[] = [],
): string {
  return redactString(message, extraSecrets);
}

export function collectConfiguredSecrets(
  env: NodeJS.ProcessEnv,
  names: readonly string[],
): string[] {
  const secrets: string[] = [];
  for (const name of names) {
    const value = env[name];
    if (typeof value === "string" && value.length > 0) {
      secrets.push(value);
    }
  }
  return secrets;
}
