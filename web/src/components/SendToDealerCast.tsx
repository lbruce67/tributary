import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "../lib/api";
import { CONTENT_QUEUE_URL } from "./Brand";
import { Button } from "./ui";

type Handoff = {
  recording_id: string;
  state: "preparing" | "sending" | "sent" | "failed";
  public_id: string | null;
  cm_state: string | null;
  error: string | null;
  requested_by: string;
  updated_at: number;
};

const CM_WORDS: Record<string, string> = {
  pending: "DealerCast is fetching the files",
  downloading: "DealerCast is fetching the files",
  verified: "Files verified in DealerCast",
  DISCOVERED: "Files verified in DealerCast",
  STABLE: "Files verified in DealerCast",
  INTAKE_VERIFIED: "Files verified in DealerCast",
  PRODUCING: "DealerCast is producing the episode",
  READY_FOR_REVIEW: "Ready for review in the content queue",
  QUEUED: "Waiting for approval in the content queue",
  APPROVED: "Approved",
};

/** What the person sees for a handoff, in words. */
export function handoffLine(h: Handoff | null, connected: boolean): string {
  if (!connected && !h) return "Not connected to DealerCast yet.";
  if (!h) return "Sends the full episode MP4 and WAV to DealerCast for production and review.";
  if (h.state === "preparing") return "Making the episode MP4 and WAV…";
  if (h.state === "sending") return "Sending to DealerCast…";
  if (h.state === "failed") return h.error ?? "Sending failed.";
  if (h.error) return h.error;
  return `${h.public_id ?? "Sent"} · ${CM_WORDS[h.cm_state ?? ""] ?? "Sent to DealerCast"}`;
}

/** "Send to DealerCast" for one take, with its live status. */
export function SendToDealerCast({ recordingId, ready }: { recordingId: string; ready: boolean }) {
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const [connected, setConnected] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await api<{ handoff: Handoff | null; connected: boolean }>(`/api/recordings/${recordingId}/dealercast`);
      setHandoff(res.handoff);
      setConnected(res.connected);
    } catch {
      /* the take card shows its own errors */
    }
  }, [recordingId]);

  useEffect(() => {
    void load();
  }, [load]);

  const moving = handoff?.state === "preparing" || handoff?.state === "sending" || (handoff?.state === "sent" && !["PRODUCING", "READY_FOR_REVIEW", "QUEUED", "APPROVED", "failed"].includes(handoff.cm_state ?? ""));
  useEffect(() => {
    if (!moving) return;
    const timer = setInterval(() => void load(), handoff?.state === "sent" ? 15000 : 4000);
    return () => clearInterval(timer);
  }, [moving, handoff?.state, load]);

  const send = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ handoff: Handoff }>(`/api/recordings/${recordingId}/dealercast`, { body: {} });
      setHandoff(res.handoff);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : "Could not send the take.");
    } finally {
      setBusy(false);
    }
  };

  const sent = handoff?.state === "sent" && !handoff.error;
  const failed = handoff?.state === "failed" || Boolean(handoff?.error);
  return (
    <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-edge bg-ink/60 px-4 py-3">
      <div className="min-w-0">
        <p className="font-display text-lg uppercase tracking-wide text-white">The DealerCast</p>
        <p role="status" className={`text-sm ${failed ? "text-rec" : "text-gray-300"}`}>
          {error ?? handoffLine(handoff, connected)}
        </p>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {sent && (
          <a href={CONTENT_QUEUE_URL} className="text-sm font-semibold text-accent hover:underline">
            Open content queue
          </a>
        )}
        {!sent && (
          <Button
            disabled={!ready || !connected || busy || handoff?.state === "preparing" || handoff?.state === "sending"}
            onClick={() => void send()}
            title={!ready ? "Every track must be ready first" : undefined}
          >
            {failed ? "Try again" : "Send to DealerCast"}
          </Button>
        )}
      </div>
    </div>
  );
}
