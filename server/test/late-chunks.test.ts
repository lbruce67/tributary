import assert from "node:assert/strict";
import fs from "node:fs";
import { test } from "node:test";
import { db } from "../src/lib/db.js";
import { chunkPath, rawTrackPath, wavTrackPath } from "../src/lib/storage.js";
import { checkTrackUploaded, releaseOpenTracks } from "../src/jobs/pipeline.js";

const RATE = 48000;
const CHANNELS = 2;
const BYTES_PER_SEC = RATE * CHANNELS * 2;

function pcmChunk(seconds: number, fill: number): Buffer {
  return Buffer.alloc(BYTES_PER_SEC * seconds, fill);
}

function seedTrack(): void {
  const now = Date.now();
  db.prepare("INSERT INTO users (id, email, name, password_hash, created_at) VALUES (?, ?, ?, ?, ?)").run(
    "user-late",
    "late@example.com",
    "Host",
    "x",
    now
  );
  db.prepare("INSERT INTO studios (id, user_id, name, created_at) VALUES (?, ?, ?, ?)").run(
    "studio-late",
    "user-late",
    "Show",
    now
  );
  db.prepare(
    "INSERT INTO sessions (id, studio_id, title, status, invite_token, created_at, ended_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
  ).run("session-late", "studio-late", "Late chunks", "ended", "invite-late", now, now);
  db.prepare(
    "INSERT INTO participants (id, session_id, name, role, token, created_at) VALUES (?, ?, ?, ?, ?, ?)"
  ).run("guest-late", "session-late", "Ken Luna", "guest", "tok-late", now);
  db.prepare(
    "INSERT INTO recordings (id, session_id, started_at_ms, stopped_at_ms, status) VALUES (?, ?, ?, ?, ?)"
  ).run("rec-late", "session-late", now - 60_000, now, "processing");
  db.prepare(
    `INSERT INTO tracks (id, recording_id, session_id, participant_id, type, mime_type, status, start_offset_ms, size_bytes, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, 0, ?, ?)`
  ).run(
    "track-late",
    "rec-late",
    "session-late",
    "guest-late",
    "pcm",
    "audio/pcm;rate=48000;channels=2;format=s16le",
    "recording",
    BYTES_PER_SEC,
    now
  );
}

async function waitFor(trackId: string, status: string): Promise<void> {
  const deadline = Date.now() + 8000;
  while (Date.now() < deadline) {
    const row = db.prepare("SELECT status FROM tracks WHERE id = ?").get(trackId) as { status: string };
    if (row.status === status) return;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  const row = db.prepare("SELECT status, error FROM tracks WHERE id = ?").get(trackId) as {
    status: string;
    error: string | null;
  };
  assert.equal(row.status, status, row.error ?? "track did not reach the expected status");
}

test("chunks that arrive after an early close are appended to the take", async () => {
  seedTrack();
  const first = chunkPath("track-late", 0);
  fs.mkdirSync(first.replace(/[^/]+$/, ""), { recursive: true });
  fs.writeFileSync(first, pcmChunk(1, 1));
  db.prepare("INSERT INTO chunks (track_id, idx, size_bytes, received_at) VALUES (?, 0, ?, ?)").run(
    "track-late",
    BYTES_PER_SEC,
    Date.now()
  );

  releaseOpenTracks("rec-late");
  await waitFor("track-late", "ready");

  const closed = db
    .prepare("SELECT assembled_chunk_count, duration_ms FROM tracks WHERE id = ?")
    .get("track-late") as { assembled_chunk_count: number; duration_ms: number };
  assert.equal(closed.assembled_chunk_count, 1);
  assert.ok(closed.duration_ms >= 900 && closed.duration_ms <= 1100);
  assert.equal(fs.statSync(rawTrackPath("track-late", "pcm")).size, BYTES_PER_SEC);

  const second = chunkPath("track-late", 1);
  fs.mkdirSync(second.replace(/[^/]+$/, ""), { recursive: true });
  fs.writeFileSync(second, pcmChunk(1, 2));
  db.prepare("INSERT INTO chunks (track_id, idx, size_bytes, received_at) VALUES (?, 1, ?, ?)").run(
    "track-late",
    BYTES_PER_SEC,
    Date.now()
  );
  db.prepare("UPDATE tracks SET final_chunk_count = 2 WHERE id = ?").run("track-late");

  checkTrackUploaded("track-late");
  await waitFor("track-late", "ready");

  const finished = db
    .prepare("SELECT assembled_chunk_count, duration_ms FROM tracks WHERE id = ?")
    .get("track-late") as { assembled_chunk_count: number; duration_ms: number };
  assert.equal(finished.assembled_chunk_count, 2);
  assert.ok(finished.duration_ms >= 1900 && finished.duration_ms <= 2100);
  assert.equal(fs.statSync(rawTrackPath("track-late", "pcm")).size, BYTES_PER_SEC * 2);
  assert.ok(fs.existsSync(wavTrackPath("track-late")));
});
