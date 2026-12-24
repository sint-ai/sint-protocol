/**
 * SINT Gateway Server — Ledger routes.
 *
 * Read the verified local chain and check the durable target before signing
 * a proof in PostgreSQL mode.
 */

import { Hono } from "hono";
import { queryLedger, generateProof, generateProofReceipt } from "@pshkv/gate-evidence-ledger";
import type { ServerContext } from "../server.js";

export function ledgerRoutes(ctx: ServerContext): Hono {
  const app = new Hono();

  app.get("/v1/ledger", (c) => {
    const agentId = c.req.query("agentId");
    const eventType = c.req.query("eventType") as any;
    const limit = parseInt(c.req.query("limit") ?? "100", 10);
    const offset = parseInt(c.req.query("offset") ?? "0", 10);

    const events = queryLedger(ctx.ledger.getAll(), {
      agentId: agentId ?? undefined,
      eventType: eventType ?? undefined,
      limit,
      offset,
    });

    const serialized = events.map((e) => ({
      ...e,
      sequenceNumber: e.sequenceNumber.toString(),
    }));

    return c.json({
      events: serialized,
      total: ctx.ledger.length,
      chainIntegrity: ctx.ledger.verifyChain().ok,
    });
  });

  /**
   * GET /v1/ledger/query
   *
   * Semantic query endpoint — filter events by multiple criteria.
   * Returns events in descending timestamp order.
   *
   * Query params:
   *   agentId, resource, action, tier, from, to, eventType, limit (default 50)
   */
  app.get("/v1/ledger/query", (c) => {
    const agentId = c.req.query("agentId");
    const resource = c.req.query("resource");
    const action = c.req.query("action");
    const tier = c.req.query("tier");
    const from = c.req.query("from");
    const to = c.req.query("to");
    const eventType = c.req.query("eventType") as any;
    const limit = parseInt(c.req.query("limit") ?? "50", 10);

    let events = queryLedger(ctx.ledger.getAll(), {
      agentId: agentId ?? undefined,
      eventType: eventType ?? undefined,
      fromTimestamp: from ?? undefined,
      toTimestamp: to ?? undefined,
    });

    // Additional semantic filters not covered by base queryLedger
    if (resource) {
      events = events.filter(
        (e) =>
          typeof e.payload["resource"] === "string" &&
          e.payload["resource"] === resource,
      );
    }

    if (action) {
      events = events.filter(
        (e) =>
          typeof e.payload["action"] === "string" &&
          e.payload["action"] === action,
      );
    }

    if (tier) {
      events = events.filter(
        (e) =>
          typeof e.payload["tier"] === "string" &&
          e.payload["tier"] === tier,
      );
    }

    // Sort descending by timestamp
    const sorted = [...events].sort(
      (a, b) =>
        new Date(b.timestamp).getTime() - new Date(a.timestamp).getTime(),
    );

    const paginated = sorted.slice(0, limit);

    const serialized = paginated.map((e) => ({
      ...e,
      sequenceNumber: e.sequenceNumber.toString(),
    }));

    return c.json({
      events: serialized,
      total: sorted.length,
      limit,
      chainIntegrity: ctx.ledger.verifyChain().ok,
    });
  });

  /**
   * GET /v1/ledger/:eventId/proof
   *
   * Returns the NIST-style chain-of-custody proof for a specific event.
   */
  app.get("/v1/ledger/:eventId/proof", async (c) => {
    const eventId = c.req.param("eventId");

    const allEvents = [...ctx.ledger.getAll()];
    const proof = generateProof(allEvents, eventId);

    if (!proof) {
      return c.json({ error: "Event not found", eventId }, 404);
    }
    if (!ctx.ledger.verifyChain().ok) {
      return c.json({ error: "Ledger chain integrity failure" }, 409);
    }
    const eventIndex = allEvents.findIndex(event => event.eventId === eventId);
    const target = allEvents[eventIndex]!;
    // The writer can be one event ahead of the store while an append settles.
    if (ctx.backend.store === "postgres") {
      const persisted = await ctx.ledgerStore.getById(eventId).catch(() => undefined);
      if (persisted?.hash !== target.hash) return c.json({ error: "AUDIT_UNAVAILABLE" }, 503);
    }
    const signedReceipt = generateProofReceipt(target, allEvents.slice(0, eventIndex + 1),
      ctx.ledgerSigner.publicKey, ctx.ledgerSigner.sign);
    return c.json({ ...proof, signedReceipt });
  });

  return app;
}
