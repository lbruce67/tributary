import type { FastifyInstance } from "fastify";
import { db, type RecordingRow } from "../lib/db.js";
import { requireUser } from "../lib/auth.js";
import { dealercastConfig, getHandoff, refreshFromCm, startHandoff } from "../lib/dealercast.js";

function memberRecording(userId: string, recordingId: string): RecordingRow | undefined {
  return db
    .prepare(
      `SELECT r.* FROM recordings r
       JOIN sessions s ON s.id = r.session_id
       JOIN studio_members mem ON mem.studio_id = s.studio_id AND mem.user_id = ?
       WHERE r.id = ?`
    )
    .get(userId, recordingId) as RecordingRow | undefined;
}

export function registerDealercastRoutes(app: FastifyInstance): void {
  // Send a finished take to DealerCast. Safe to press again: a sent take is not sent twice.
  app.post("/api/recordings/:recordingId/dealercast", async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return;
    const { recordingId } = req.params as { recordingId: string };
    const recording = memberRecording(user.id, recordingId);
    if (!recording) return reply.code(404).send({ error: "Recording not found" });
    if (recording.status !== "ready") return reply.code(409).send({ error: "This take is still being processed. Send it once every track is ready." });
    if (!dealercastConfig()) return reply.code(503).send({ error: "The studio is not connected to DealerCast yet." });
    return { handoff: startHandoff(recording, user.name || user.email) };
  });

  app.get("/api/recordings/:recordingId/dealercast", async (req, reply) => {
    const user = requireUser(req, reply);
    if (!user) return;
    const { recordingId } = req.params as { recordingId: string };
    if (!memberRecording(user.id, recordingId)) return reply.code(404).send({ error: "Recording not found" });
    const row = getHandoff(recordingId);
    return { handoff: row ? await refreshFromCm(row) : null, connected: Boolean(dealercastConfig()) };
  });
}
