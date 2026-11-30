/**
 * "Send to DealerCast": hand a finished take to the DealerCast pipeline in Content Machine.
 *
 * The studio renders the full-episode MP4 and the mixed WAV, checksums both, and tells
 * Content Machine their export IDs. Content Machine downloads and verifies them itself.
 * Config: DEALERCAST_CM_URL (Content Machine base URL) and DEALERCAST_CM_TOKEN (an operator
 * API token for the DealerCast tenant). Optional DEALERCAST_ORGANIZATION / DEALERCAST_SERIES.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { db, type ExportRow } from "./db.js";
import { newId } from "./ids.js";
import { exportPath } from "./storage.js";
import { broadcast } from "./rooms.js";
import { onExportFinished, queueMixedExport } from "../jobs/pipeline.js";

export type HandoffRow = {
  recording_id: string;
  session_id: string;
  state: "preparing" | "sending" | "sent" | "failed";
  video_export_id: string | null;
  audio_export_id: string | null;
  public_id: string | null;
  cm_state: string | null;
  error: string | null;
  requested_by: string;
  created_at: number;
  updated_at: number;
};

type Fetch = typeof fetch;
let fetchImpl: Fetch = (...args) => fetch(...args);

/** Tests swap the network call. */
export function setDealercastFetch(fn: Fetch): void {
  fetchImpl = fn;
}

export function dealercastConfig(): { url: string; token: string } | null {
  const url = (process.env.DEALERCAST_CM_URL ?? "").trim().replace(/\/+$/, "");
  const token = (process.env.DEALERCAST_CM_TOKEN ?? "").trim();
  return /^https?:\/\//.test(url) && token ? { url, token } : null;
}

export function getHandoff(recordingId: string): HandoffRow | undefined {
  return db.prepare("SELECT * FROM dealercast_handoffs WHERE recording_id = ?").get(recordingId) as HandoffRow | undefined;
}

function save(row: HandoffRow): HandoffRow {
  row.updated_at = Date.now();
  db.prepare(
    `INSERT INTO dealercast_handoffs (recording_id, session_id, state, video_export_id, audio_export_id, public_id, cm_state, error, requested_by, created_at, updated_at)
     VALUES (@recording_id, @session_id, @state, @video_export_id, @audio_export_id, @public_id, @cm_state, @error, @requested_by, @created_at, @updated_at)
     ON CONFLICT(recording_id) DO UPDATE SET state=@state, video_export_id=@video_export_id, audio_export_id=@audio_export_id,
       public_id=@public_id, cm_state=@cm_state, error=@error, requested_by=@requested_by, updated_at=@updated_at`
  ).run(row);
  broadcast(row.session_id, { t: "dealercast-status", recordingId: row.recording_id, handoff: row });
  return row;
}

function newFullExport(recording: { id: string; session_id: string }, type: "mixed_video" | "mixed_audio"): string {
  const row: ExportRow = {
    id: newId(),
    session_id: recording.session_id,
    recording_id: recording.id,
    type,
    status: "queued",
    format: type === "mixed_video" ? "mp4" : "wav",
    size_bytes: null,
    duration_ms: null,
    error: null,
    created_at: Date.now(),
    params_json: null, // the whole take, no trims or captions: this is the episode master
  };
  db.prepare(
    "INSERT INTO exports (id, session_id, recording_id, type, status, format, created_at, params_json) VALUES (?, ?, ?, ?, ?, ?, ?, NULL)"
  ).run(row.id, row.session_id, row.recording_id, row.type, row.status, row.format, row.created_at);
  queueMixedExport(row);
  return row.id;
}

function exportRow(id: string | null): ExportRow | undefined {
  return id ? (db.prepare("SELECT * FROM exports WHERE id = ?").get(id) as ExportRow | undefined) : undefined;
}

/** Reuse a finished full-take export of this type if there is one, else render a new one. */
function fullExport(recording: { id: string; session_id: string }, type: "mixed_video" | "mixed_audio"): string {
  const ready = db
    .prepare("SELECT id FROM exports WHERE recording_id = ? AND type = ? AND status IN ('ready','queued','processing') AND params_json IS NULL ORDER BY created_at DESC LIMIT 1")
    .get(recording.id, type) as { id: string } | undefined;
  return ready ? ready.id : newFullExport(recording, type);
}

/** Start (or restart) the handoff for a take. Returns the row; sending happens when both files are ready. */
export function startHandoff(recording: { id: string; session_id: string; status: string }, requestedBy: string): HandoffRow {
  const existing = getHandoff(recording.id);
  if (existing && (existing.state === "sent" || existing.state === "preparing" || existing.state === "sending")) return existing;
  const now = Date.now();
  const row = save({
    recording_id: recording.id,
    session_id: recording.session_id,
    state: "preparing",
    video_export_id: fullExport(recording, "mixed_video"),
    audio_export_id: fullExport(recording, "mixed_audio"),
    public_id: existing?.public_id ?? null,
    cm_state: null,
    error: null,
    requested_by: requestedBy,
    created_at: existing?.created_at ?? now,
    updated_at: now,
  });
  void advance(recording.id);
  return row;
}

function sha256File(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    fs.createReadStream(path).on("error", reject).on("data", (c) => hash.update(c)).on("end", () => resolve(hash.digest("hex")));
  });
}

const inFlight = new Set<string>();

/** Move a handoff on: wait for both exports, then send the take to Content Machine. */
export async function advance(recordingId: string): Promise<HandoffRow | undefined> {
  const row = getHandoff(recordingId);
  if (!row || row.state !== "preparing" || inFlight.has(recordingId)) return row;
  const video = exportRow(row.video_export_id);
  const audio = exportRow(row.audio_export_id);
  const failed = [video, audio].find((e) => !e || e.status === "failed");
  if (failed) {
    return save({ ...row, state: "failed", error: `The ${failed?.type === "mixed_audio" ? "WAV" : "MP4"} could not be made${failed?.error ? `: ${failed.error}` : ""}. Try again.` });
  }
  if (video!.status !== "ready" || audio!.status !== "ready") return row;

  const config = dealercastConfig();
  if (!config) return save({ ...row, state: "failed", error: "The studio is not connected to DealerCast (DEALERCAST_CM_URL / DEALERCAST_CM_TOKEN)." });

  inFlight.add(recordingId);
  try {
    save({ ...row, state: "sending", error: null });
    const recording = db.prepare("SELECT * FROM recordings WHERE id = ?").get(recordingId) as { id: string; session_id: string; started_at_ms: number; stopped_at_ms: number | null };
    const session = db
      .prepare("SELECT s.id, s.title, st.name AS studio_name FROM sessions s JOIN studios st ON st.id = s.studio_id WHERE s.id = ?")
      .get(recording.session_id) as { id: string; title: string; studio_name: string };
    const takes = db.prepare("SELECT id FROM recordings WHERE session_id = ? ORDER BY started_at_ms ASC").all(recording.session_id) as { id: string }[];
    const participants = db
      .prepare(
        `SELECT DISTINCT p.name, p.role FROM participants p JOIN tracks t ON t.participant_id = p.id
         WHERE t.recording_id = ? ORDER BY CASE p.role WHEN 'host' THEN 0 ELSE 1 END, p.name`
      )
      .all(recordingId) as { name: string; role: string }[];
    const file = async (e: ExportRow) => ({ export_id: e.id, sha256: await sha256File(exportPath(e.id, e.format)), bytes: fs.statSync(exportPath(e.id, e.format)).size });
    const body = {
      recording_id: recordingId,
      session_id: session.id,
      session_title: session.title,
      take_number: takes.findIndex((t) => t.id === recordingId) + 1,
      studio_name: session.studio_name,
      recorded_at: recording.started_at_ms,
      duration_ms: video!.duration_ms ?? (recording.stopped_at_ms ? recording.stopped_at_ms - recording.started_at_ms : null),
      participants,
      video: await file(video!),
      audio: await file(audio!),
      requested_by: row.requested_by,
      ...(process.env.DEALERCAST_ORGANIZATION && process.env.DEALERCAST_SERIES
        ? { organization: process.env.DEALERCAST_ORGANIZATION, series: process.env.DEALERCAST_SERIES }
        : {}),
    };
    const res = await fetchImpl(`${config.url}/api/v1/dealercast/intake/studio`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-token": config.token },
      body: JSON.stringify(body),
    });
    const data = (await res.json().catch(() => null)) as { data?: { public_id?: string; state?: string }; error?: { message?: string } } | null;
    if (!res.ok || !data?.data?.public_id) {
      const why = data?.error?.message ?? `Content Machine answered ${res.status}`;
      return save({ ...row, state: "failed", error: `DealerCast did not accept the take: ${why}` });
    }
    return save({ ...row, state: "sent", public_id: data.data.public_id, cm_state: data.data.state ?? null, error: null });
  } catch (err) {
    return save({ ...row, state: "failed", error: `Could not reach DealerCast: ${err instanceof Error ? err.message : String(err)}` });
  } finally {
    inFlight.delete(recordingId);
  }
}

/** Ask Content Machine how the take is doing (downloaded, verified, failed). */
export async function refreshFromCm(row: HandoffRow): Promise<HandoffRow> {
  const config = dealercastConfig();
  if (!config || row.state !== "sent") return row;
  try {
    const res = await fetchImpl(`${config.url}/api/v1/dealercast/intake/studio/${encodeURIComponent(row.recording_id)}`, { headers: { "x-api-token": config.token } });
    if (!res.ok) return row;
    const data = (await res.json()) as { data?: { state?: string; error?: string | null; pipeline_status?: string | null } };
    const cmState = data.data?.pipeline_status ?? data.data?.state ?? row.cm_state;
    const error = data.data?.state === "failed" ? data.data.error ?? "DealerCast could not verify the files." : null;
    if (cmState === row.cm_state && error === row.error) return row;
    return save({ ...row, cm_state: cmState ?? null, error });
  } catch {
    return row;
  }
}

onExportFinished((exportId) => {
  const row = db
    .prepare("SELECT recording_id FROM dealercast_handoffs WHERE state = 'preparing' AND (video_export_id = ? OR audio_export_id = ?)")
    .get(exportId, exportId) as { recording_id: string } | undefined;
  if (row) void advance(row.recording_id);
});

/** After a restart: finish handoffs whose exports completed while the server was down. */
export function resumeHandoffs(): void {
  const rows = db.prepare("SELECT recording_id FROM dealercast_handoffs WHERE state IN ('preparing','sending')").all() as { recording_id: string }[];
  for (const r of rows) {
    db.prepare("UPDATE dealercast_handoffs SET state = 'preparing' WHERE recording_id = ? AND state = 'sending'").run(r.recording_id);
    void advance(r.recording_id);
  }
}
