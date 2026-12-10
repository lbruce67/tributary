import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { db } from "../src/lib/db.js";
import { chunkPath } from "../src/lib/storage.js";
import { releaseOpenTracks } from "../src/jobs/pipeline.js";

function seed(): { recordingId: string; openId: string; readyId: string } {
  const now = Date.now();
  db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)").run(
    "user-1",
    "host@example.com",
    "Host",
    "x",
    now
  );
  db.prepare("INSERT INTO studios (id, user_id, name, created_at) VALUES (?, ?, ?, ?)").run(
    "studio-1",
    "user-1",
    "Show",
    now
  );
  db.prepare(
    "INSERT INTO sessions (id, studio_id, title, status, invite_token, created_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run("session-1", "studio-1", "AI-SEO", "ended", "invite-1", now, now);
  db.prepare(
    "INSERT INTO participants (id, session_id, name, role, token, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run("host", "session-1", "Larry Bruce", "host", "tok-host", now);
  db.prepare(
    "INSERT INTO participants (id, session_id, name, role, token, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run("guest", "session-1", "Ken Luna", "guest", "tok-guest", now);
  db.prepare(
    "INSERT INTO recordings (id, session_id, started_at_ms, stopped_at_ms, status) VALUES (?, ?, ?, ?, ?)"
  ).run("rec-1", "session-1", now - 60_000, now, "processing");
  db.prepare(
    `INSERT INTO tracks (id, recording_id, session_id, participant_id, type, mime_type, status, start_offset_ms, size_bytes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 0, ?)`
  ).run("track-open", "rec-1", "session-1", "guest", "camera", "video/webm", "recording", now);
  db.prepare(
    `INSERT INTO tracks (id, recording_id, session_id, participant_id, type, mime_type, status, start_offset_ms, size_bytes, duration_ms, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 10, 1000, ?)`
  ).run("track-ready", "rec-1", "session-1", "host", "camera", "video/webm", "ready", now);
  return { recordingId: "rec-1", openId: "track-open", readyId: "track-ready" };
}

test("a guest track still recording is dropped so the take can finish", () => {
  const { recordingId, openId } = seed();
  const result = releaseOpenTracks(recordingId);
  assert.equal(result.released, 1);

  const open = db.prepare("SELECT status, error FROM tracks WHERE id = ?").get(openId) as {
    status: string;
    error: string;
  };
  assert.equal(open.status, "failed");
  assert.match(open.error, /Stopped by the host/);

  const recording = db.prepare("SELECT status FROM recordings WHERE id = ?").get(recordingId) as {
    status: string;
  };
  assert.equal(recording.status, "ready");
  const session = db.prepare("SELECT status FROM sessions WHERE id = ?").get("session-1") as {
    status: string;
  };
  assert.equal(session.status, "ended");
});

test("media that already arrived is sent to processing instead of staying on recording", async () => {
  const now = Date.now();
  db.prepare(
    "INSERT INTO participants (id, session_id, name, role, token, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run("guest-2", "session-1", "Ken Luna", "guest", "tok-guest-2", now);
  db.prepare(
    "INSERT INTO recordings (id, session_id, started_at_ms, stopped_at_ms, status) VALUES (?, ?, ?, ?, ?)"
  ).run("rec-2", "session-1", now - 60_000, now, "processing");
  db.prepare(
    `INSERT INTO tracks (id, recording_id, session_id, participant_id, type, mime_type, status, start_offset_ms, size_bytes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 4, ?)`
  ).run("track-partial", "rec-2", "session-1", "guest-2", "pcm", "audio/pcm;rate=48000;channels=1", "recording", now);
  db.prepare(
    `INSERT INTO tracks (id, recording_id, session_id, participant_id, type, mime_type, status, start_offset_ms, size_bytes, duration_ms, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, 10, 1000, ?)`
  ).run("track-ready-2", "rec-2", "session-1", "host", "camera", "video/webm", "ready", now);
  const file = chunkPath("track-partial", 0);
  fs.mkdirSync(file.replace(/[^/]+$/, ""), { recursive: true });
  fs.writeFileSync(file, Buffer.from("pcm!"));
  db.prepare("INSERT INTO chunks (track_id, idx, size_bytes, received_at) VALUES (?, 0, 4, ?)").run(
    "track-partial",
    now
  );

  const result = releaseOpenTracks("rec-2");
  assert.equal(result.released, 1);
  const open = db.prepare("SELECT status, final_chunk_count FROM tracks WHERE id = ?").get("track-partial") as {
    status: string;
    final_chunk_count: number;
  };
  assert.notEqual(open.status, "recording");
  assert.equal(open.final_chunk_count, 1);

  const deadline = Date.now() + 8000;
  let status = "";
  while (Date.now() < deadline) {
    status = (
      db.prepare("SELECT status FROM recordings WHERE id = ?").get("rec-2") as { status: string }
    ).status;
    if (status === "ready" || status === "failed") break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(status, "ready");
});
