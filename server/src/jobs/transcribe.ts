import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Readable } from "node:stream";
import { pipeline as streamPipeline } from "node:stream/promises";
import { Agent } from "undici";
import {
  db,
  type TranscriptRow,
  type TranscriptSegment,
  type TranscriptWord,
  type TrackRow,
} from "../lib/db.js";
import { newId } from "../lib/ids.js";
import { removeTrackMedia } from "../lib/session-media.js";
import { DATA_DIR, wavTrackPath } from "../lib/storage.js";
import { broadcast } from "../lib/rooms.js";
import { enqueue } from "./pipeline.js";

const WHISPER_CLI = process.env.WHISPER_CLI ?? "whisper-cli";

/**
 * faster-whisper over HTTP (speaches or any OpenAI-compatible server), used when TRANSCRIBE_URL is set,
 * e.g. http://127.0.0.1:8000/v1. Each person's own track is sent separately, so speakers are exact.
 */
const TRANSCRIBE_URL = (process.env.TRANSCRIBE_URL ?? "").trim().replace(/\/+$/, "");
const TRANSCRIBE_MODEL = process.env.TRANSCRIBE_MODEL ?? "Systran/faster-whisper-small";
const TRANSCRIBE_API_KEY = process.env.TRANSCRIBE_API_KEY ?? "";

type Fetch = typeof fetch;
let fetchImpl: Fetch = (...args) => fetch(...args);
/** Tests swap the network call. */
export function setTranscribeFetch(fn: Fetch): void {
  fetchImpl = fn;
}

const TRANSIENT_FETCH = /fetch failed|econnreset|econnrefused|etimedout|timed out|timeout|connection reset|connection refused|network/i;
const FETCH_TRIES = 3;
/** Undici's default is 5 minutes with no response headers. A full episode on CPU takes longer than that. */
export const TRANSCRIBE_TIMEOUT_MS = 2 * 60 * 60 * 1000;
export const transcribeDispatcher = new Agent({
  headersTimeout: TRANSCRIBE_TIMEOUT_MS,
  bodyTimeout: TRANSCRIBE_TIMEOUT_MS,
  connectTimeout: 30_000,
});
const FULL_WINDOW = /UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|Headers Timeout|Body Timeout/i;

/** `fetch failed` alone hides the socket error. Keep the cause so a dropped connection can be retried. */
export function transcriptionErrorText(err: unknown): string {
  if (!(err instanceof Error)) return String(err);
  const cause = (err as { cause?: unknown }).cause;
  if (!(cause instanceof Error)) return err.message;
  const code = "code" in cause && cause.code ? String(cause.code) : "";
  const extra = [code, cause.message].filter(Boolean).join(" ");
  return extra ? `${err.message} (${extra})` : err.message;
}

function transientFetch(err: unknown): boolean {
  // A headers timeout already waited the full window. Repeating it inside this job would stack multi-hour attempts.
  if (FULL_WINDOW.test(transcriptionErrorText(err))) return false;
  return err instanceof TypeError && TRANSIENT_FETCH.test(transcriptionErrorText(err));
}

type TranscribeInit = RequestInit & { dispatcher: Agent };

type HttpResult = { language?: string; segments?: { start: number; end: number; text: string }[]; words?: { start: number; end: number; word: string }[] };

async function postTranscription(wav16: string): Promise<Response> {
  let last: unknown;
  for (let attempt = 1; attempt <= FETCH_TRIES; attempt++) {
    const form = new FormData();
    form.append("file", await fs.openAsBlob(wav16, { type: "audio/wav" }), path.basename(wav16));
    form.append("model", TRANSCRIBE_MODEL);
    form.append("response_format", "verbose_json");
    form.append("timestamp_granularities[]", "segment");
    form.append("timestamp_granularities[]", "word");
    try {
      const init: TranscribeInit = {
        method: "POST",
        headers: TRANSCRIBE_API_KEY ? { Authorization: `Bearer ${TRANSCRIBE_API_KEY}` } : {},
        body: form,
        dispatcher: transcribeDispatcher,
      };
      return await fetchImpl(`${TRANSCRIBE_URL}/audio/transcriptions`, init);
    } catch (err) {
      last = err;
      if (attempt === FETCH_TRIES || !transientFetch(err)) throw err;
      await new Promise((resolve) => setTimeout(resolve, 500 * attempt));
    }
  }
  throw last;
}

/** Transcribe one 16 kHz mono WAV over HTTP. Downloads the model once if the server does not have it yet. */
export async function transcribeOverHttp(wav16: string): Promise<HttpResult> {
  let res = await postTranscription(wav16);
  if (res.status === 404) {
    // speaches only serves models it has downloaded: fetch it once, then retry.
    const dl = await fetchImpl(`${TRANSCRIBE_URL}/models/${TRANSCRIBE_MODEL}`, {
      method: "POST",
      headers: TRANSCRIBE_API_KEY ? { Authorization: `Bearer ${TRANSCRIBE_API_KEY}` } : {},
      dispatcher: transcribeDispatcher,
    } as RequestInit);
    if (!dl.ok) throw new Error(`transcription server could not load ${TRANSCRIBE_MODEL}: HTTP ${dl.status}`);
    res = await postTranscription(wav16);
  }
  if (!res.ok) throw new Error(`transcription server answered ${res.status}: ${(await res.text()).slice(0, 300)}`);
  return (await res.json()) as HttpResult;
}

/** Turn an OpenAI-style verbose_json answer into studio segments and words, on the take's timeline. */
export function fromHttpResult(result: HttpResult, offsetMs: number, speaker: string, trackId: string): { segments: TranscriptSegment[]; words: TranscriptWord[] } {
  const ms = (s: number) => Math.round(s * 1000) + offsetMs;
  const segments = (result.segments ?? [])
    .map((s) => ({ startMs: ms(s.start), endMs: ms(s.end), text: String(s.text ?? "").trim(), speaker, trackId }))
    .filter((s) => s.text);
  const words = (result.words ?? [])
    .map((w) => ({ startMs: ms(w.start), endMs: ms(w.end), text: String(w.word ?? "").trim(), speaker, trackId }))
    .filter((w) => w.text);
  return { segments, words };
}
const MODEL_PATH =
  process.env.WHISPER_MODEL ?? path.join(DATA_DIR, "models", "ggml-base.bin");
const MODEL_URL =
  "https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.bin";

function run(bin: string, args: string[], timeoutMs = 60 * 60 * 1000): Promise<string> {
  return new Promise((resolve, reject) => {
    execFile(bin, args, { timeout: timeoutMs, maxBuffer: 256 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) reject(new Error(`${bin} failed: ${stderr?.slice(-2000) || err.message}`));
      else resolve(stdout);
    });
  });
}

let modelDownload: Promise<void> | null = null;

/** Download the whisper model on first use (~148MB, one-time). */
async function ensureModel(): Promise<void> {
  if (fs.existsSync(MODEL_PATH)) return;
  modelDownload ??= (async () => {
    console.log(`[transcribe] downloading whisper model to ${MODEL_PATH} (~148MB, one-time)…`);
    fs.mkdirSync(path.dirname(MODEL_PATH), { recursive: true });
    const res = await fetch(MODEL_URL);
    if (!res.ok || !res.body) throw new Error(`model download failed: HTTP ${res.status}`);
    const tmp = `${MODEL_PATH}.download`;
    await streamPipeline(Readable.fromWeb(res.body as any), fs.createWriteStream(tmp));
    fs.renameSync(tmp, MODEL_PATH);
    console.log("[transcribe] model ready");
  })().catch((err) => {
    modelDownload = null; // allow retry on next request
    throw err;
  });
  await modelDownload;
}

export function queueTranscription(recordingId: string, sessionId: string): TranscriptRow {
  // One transcript per take; re-transcribing replaces the previous run.
  db.prepare("DELETE FROM transcripts WHERE recording_id = ?").run(recordingId);
  const row: TranscriptRow = {
    id: newId(),
    recording_id: recordingId,
    session_id: sessionId,
    status: "queued",
    language: null,
    provider: TRANSCRIBE_URL ? "faster-whisper" : "whisper.cpp",
    segments_json: null,
    error: null,
    created_at: Date.now(),
  };
  db.prepare(
    `INSERT INTO transcripts (id, recording_id, session_id, status, provider, created_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(row.id, row.recording_id, row.session_id, row.status, row.provider, row.created_at);
  enqueue(() => transcribeRecording(row.id));
  return row;
}

async function transcribeRecording(transcriptId: string): Promise<void> {
  const transcript = db
    .prepare("SELECT * FROM transcripts WHERE id = ?")
    .get(transcriptId) as TranscriptRow | undefined;
  if (!transcript) return;

  const update = (fields: Partial<TranscriptRow>) => {
    const sets = Object.keys(fields).map((k) => `${k} = ?`).join(", ");
    db.prepare(`UPDATE transcripts SET ${sets} WHERE id = ?`).run(
      ...Object.values(fields),
      transcriptId
    );
    broadcast(transcript.session_id, {
      t: "transcript-status",
      recordingId: transcript.recording_id,
      status: fields.status ?? "processing",
    });
  };

  update({ status: "processing" });
  const usedTrackIds: string[] = [];
  try {
    if (!TRANSCRIBE_URL) await ensureModel();

    // Speech comes from per-participant mic tracks; screen audio is skipped.
    // Prefer the uncompressed PCM track when the participant has one.
    const candidates = db
      .prepare(
        `SELECT t.*, p.name AS participant_name FROM tracks t
         JOIN participants p ON p.id = t.participant_id
         WHERE t.recording_id = ? AND t.type IN ('camera', 'pcm') AND t.status = 'ready'`
      )
      .all(transcript.recording_id) as (TrackRow & { participant_name: string })[];
    const byParticipant = new Map<string, (typeof candidates)[number]>();
    for (const track of candidates) {
      const existing = byParticipant.get(track.participant_id);
      if (!existing || (track.type === "pcm" && existing.type !== "pcm")) {
        byParticipant.set(track.participant_id, track);
      }
    }
    const tracks = [...byParticipant.values()];
    usedTrackIds.push(...tracks.map((t) => t.id));
    if (tracks.length === 0) throw new Error("No ready audio tracks to transcribe");

    const allSegments: TranscriptSegment[] = [];
    const allWords: TranscriptWord[] = [];
    let language: string | null = null;

    for (const track of tracks) {
      const wav = wavTrackPath(track.id);
      if (!fs.existsSync(wav)) continue;

      // whisper.cpp wants 16kHz mono 16-bit WAV
      // Per job, so a re-transcribe that starts while another is still running never overwrites its file.
      const wav16 = path.join(DATA_DIR, "media", `${track.id}.${transcriptId}.16k.wav`);
      await run(process.env.FFMPEG_PATH ?? "ffmpeg", ["-y", "-i", wav, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wav16]);

      if (TRANSCRIBE_URL) {
        try {
          const result = await transcribeOverHttp(wav16);
          language ??= result.language ?? null;
          const { segments, words } = fromHttpResult(result, track.start_offset_ms, track.participant_name, track.id);
          allSegments.push(...segments);
          allWords.push(...words);
        } finally {
          fs.rmSync(wav16, { force: true });
        }
        continue;
      }

      const outPrefix = path.join(DATA_DIR, "media", `${track.id}.${transcriptId}.whisper`);
      await run(WHISPER_CLI, [
        "-m", MODEL_PATH,
        "-f", wav16,
        "-l", "auto",
        "-t", "4",
        "-ojf", // full JSON: segment text plus token-level offsets for word timing
        "-of", outPrefix,
        "--no-prints",
      ]);
      const result = JSON.parse(fs.readFileSync(`${outPrefix}.json`, "utf8"));
      language ??= result?.result?.language ?? null;
      for (const seg of result?.transcription ?? []) {
        const text = String(seg.text ?? "").trim();
        if (!text) continue;
        allSegments.push({
          startMs: (seg.offsets?.from ?? 0) + track.start_offset_ms,
          endMs: (seg.offsets?.to ?? 0) + track.start_offset_ms,
          text,
          speaker: track.participant_name,
          trackId: track.id,
        });
        allWords.push(
          ...tokensToWords(seg.tokens ?? [], track.start_offset_ms, track.participant_name, track.id)
        );
      }
      fs.rmSync(wav16, { force: true });
      fs.rmSync(`${outPrefix}.json`, { force: true });
    }

    allSegments.sort((a, b) => a.startMs - b.startMs);
    allWords.sort((a, b) => a.startMs - b.startMs);
    if (allSegments.length === 0) throw new Error("Transcription produced no segments");
    update({
      status: "ready",
      language,
      segments_json: JSON.stringify(allSegments),
      words_json: JSON.stringify(allWords),
      error: null,
    });
  } catch (err) {
    const message = transcriptionErrorText(err);
    console.error(`[transcribe] ${transcriptId} failed:`, message);
    const hint = TRANSCRIBE_URL
      ? ""
      : message.includes("ENOENT")
        ? " (whisper-cli is not installed; set TRANSCRIBE_URL to use the faster-whisper server instead)"
        : "";
    update({ status: "failed", error: (message + hint).slice(0, 2000) });
  }
  for (const trackId of usedTrackIds) {
    const stillThere = db.prepare("SELECT id FROM tracks WHERE id = ?").get(trackId);
    if (!stillThere) removeTrackMedia(trackId);
  }
}

/**
 * Merge whisper.cpp BPE tokens into words with timestamps.
 * A token starting with a space begins a new word; punctuation-only tokens
 * attach to the previous word; special tokens like [_BEG_] are dropped.
 */
function tokensToWords(
  tokens: { text?: string; offsets?: { from: number; to: number } }[],
  offsetMs: number,
  speaker: string,
  trackId: string
): TranscriptWord[] {
  const words: TranscriptWord[] = [];
  for (const token of tokens) {
    const text = token.text ?? "";
    if (/^\[_.+_\]$/.test(text) || text.trim() === "") continue;
    const from = (token.offsets?.from ?? 0) + offsetMs;
    const to = (token.offsets?.to ?? 0) + offsetMs;
    const startsWord = text.startsWith(" ") || words.length === 0;
    if (startsWord) {
      words.push({ startMs: from, endMs: to, text: text.trim(), speaker, trackId });
    } else {
      const last = words[words.length - 1];
      last.text += text;
      last.endMs = Math.max(last.endMs, to);
    }
  }
  return words.filter((w) => w.text.length > 0);
}

// ---- Caption/text rendering ----

function pad(n: number, len = 2): string {
  return String(n).padStart(len, "0");
}

function timestamp(ms: number, sep: "," | "."): string {
  const clamped = Math.max(0, Math.round(ms));
  const h = Math.floor(clamped / 3_600_000);
  const m = Math.floor((clamped % 3_600_000) / 60_000);
  const s = Math.floor((clamped % 60_000) / 1000);
  const frac = clamped % 1000;
  return `${pad(h)}:${pad(m)}:${pad(s)}${sep}${pad(frac, 3)}`;
}

export function renderTranscript(
  segments: TranscriptSegment[],
  format: "txt" | "srt" | "vtt"
): string {
  if (format === "txt") {
    const lines: string[] = [];
    let lastSpeaker = "";
    for (const seg of segments) {
      if (seg.speaker !== lastSpeaker) {
        lines.push("", `${seg.speaker}:`);
        lastSpeaker = seg.speaker;
      }
      lines.push(seg.text);
    }
    return lines.join("\n").trim() + "\n";
  }
  if (format === "srt") {
    return (
      segments
        .map(
          (seg, i) =>
            `${i + 1}\n${timestamp(seg.startMs, ",")} --> ${timestamp(seg.endMs, ",")}\n${seg.speaker}: ${seg.text}`
        )
        .join("\n\n") + "\n"
    );
  }
  return (
    "WEBVTT\n\n" +
    segments
      .map(
        (seg) =>
          `${timestamp(seg.startMs, ".")} --> ${timestamp(seg.endMs, ".")}\n<v ${seg.speaker}>${seg.text}`
      )
      .join("\n\n") +
    "\n"
  );
}
