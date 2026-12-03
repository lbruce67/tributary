import fs from "node:fs";
import path from "node:path";
import { db } from "./db.js";
import { EXPORTS_DIR, MEDIA_DIR, trackChunksDir } from "./storage.js";

function removeNamedFiles(dir: string, id: string): void {
  if (!fs.existsSync(dir)) return;
  for (const name of fs.readdirSync(dir)) {
    if (name === id || name.startsWith(`${id}.`)) {
      fs.rmSync(path.join(dir, name), { recursive: true, force: true });
    }
  }
}

/** Camera, screen, and mic files for one track: chunks, raw, mp4, wav, enhanced wav, and temp audio. */
export function removeTrackMedia(trackId: string): void {
  fs.rmSync(trackChunksDir(trackId), { recursive: true, force: true });
  removeNamedFiles(MEDIA_DIR, trackId);
}

/** Mixed video, mixed audio, and caption sidecar for one export. */
export function removeExportMedia(exportId: string): void {
  removeNamedFiles(EXPORTS_DIR, exportId);
}

export function listSessionMedia(sessionId: string): { trackIds: string[]; exportIds: string[] } {
  const tracks = db.prepare("SELECT id FROM tracks WHERE session_id = ?").all(sessionId) as { id: string }[];
  const exports = db.prepare("SELECT id FROM exports WHERE session_id = ?").all(sessionId) as { id: string }[];
  return { trackIds: tracks.map((t) => t.id), exportIds: exports.map((e) => e.id) };
}

export function removeCapturedMedia(trackIds: string[], exportIds: string[]): void {
  for (const id of trackIds) removeTrackMedia(id);
  for (const id of exportIds) removeExportMedia(id);
}
