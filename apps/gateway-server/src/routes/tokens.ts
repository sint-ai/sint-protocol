/**
 * SINT Gateway Server — Token routes.
 */

import { Hono } from "hono";
import {
  issueCapabilityToken,
  delegateCapabilityToken,
  generateKeypair,
} from "@pshkv/gate-capability-tokens";
import type { ServerContext } from "../server.js";

export function tokenRoutes(ctx: ServerContext): Hono {
  const app = new Hono();

  // Issue a new capability token
  app.post("/v1/tokens", async (c) => {
    const body = await c.req.json();
    const { request, privateKey } = body;

    const result = issueCapabilityToken(request, privateKey);
    if (!result.ok) {
      return c.json({ error: result.error }, 400);
    }

    await ctx.tokenStore.store(result.value);

    const granted = await ctx.appendEvent({
      eventType: "agent.capability.granted",
      agentId: request.subject,
      tokenId: result.value.tokenId,
      payload: {
        resource: request.resource,
        actions: request.actions,
      },
    });
    if (!granted.ok) return c.json({ error: "AUDIT_UNAVAILABLE" }, 503);

    return c.json(result.value, 201);
  });

  // Delegate a token (attenuation only)
  app.post("/v1/tokens/delegate", async (c) => {
    const body = await c.req.json();
    const { parentTokenId, request, privateKey } = body;

    const parentToken = await ctx.tokenStore.get(parentTokenId);
    if (!parentToken) {
      return c.json({ error: "Parent token not found" }, 404);
    }

    const result = delegateCapabilityToken(parentToken, request, privateKey);
    if (!result.ok) {
      return c.json({ error: result.error }, 400);
    }

    await ctx.tokenStore.store(result.value);

    const granted = await ctx.appendEvent({
      eventType: "agent.capability.granted",
      agentId: request.subject,
      tokenId: result.value.tokenId,
      payload: {
        resource: request.resource,
        actions: request.actions,
        delegatedFrom: parentTokenId,
      },
    });
    if (!granted.ok) return c.json({ error: "AUDIT_UNAVAILABLE" }, 503);

    return c.json(result.value, 201);
  });

  // Revoke a capability token
  app.post("/v1/tokens/revoke", async (c) => {
    const { tokenId, reason, revokedBy } = await c.req.json();

    if (typeof tokenId !== "string" || !tokenId || typeof reason !== "string" || !reason
      || typeof revokedBy !== "string" || !revokedBy) {
      return c.json(
        { error: "tokenId, reason, and revokedBy are required" },
        400,
      );
    }

    // Revoke locally
    ctx.revocationStore.revoke(tokenId, reason, revokedBy);

    // Start propagation immediately. A cache or bus outage must not skip
    // the durable record needed by a replacement gateway process.
    const propagation = Promise.allSettled([
      ctx.revocationBus.publish(tokenId, reason, revokedBy),
      ctx.cache.delete(`token:${tokenId}`),
    ]);

    const token = await ctx.tokenStore.get(tokenId);
    const revoked = await ctx.appendEvent({
      eventType: "agent.capability.revoked",
      agentId: token?.subject ?? "unknown",
      tokenId,
      payload: { reason, revokedBy },
    });
    const results = await propagation;
    if (!revoked.ok) return c.json({ error: "AUDIT_UNAVAILABLE" }, 503);

    if (results.some(result => result.status === "rejected")) {
      return c.json({ error: "REVOCATION_PROPAGATION_UNAVAILABLE" }, 503);
    }
    return c.json({ status: "revoked", tokenId });
  });

  // Generate a keypair (utility endpoint for development)
  app.post("/v1/keypair", (c) => {
    const keypair = generateKeypair();
    return c.json(keypair);
  });

  return app;
}
