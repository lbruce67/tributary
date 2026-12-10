import { useEffect, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { api, type Session, type Studio, type StudioMember } from "../lib/api";
import { CopyInviteButton } from "../components/CopyInviteButton";
import { Badge, Button, Card, Input, Select, statusTone } from "../components/ui";
import { DcLogo } from "../components/Brand";

export function StudioPage() {
  const { studioId } = useParams<{ studioId: string }>();
  const [studio, setStudio] = useState<Studio | null>(null);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [myRole, setMyRole] = useState<string>("editor");
  const [members, setMembers] = useState<StudioMember[]>([]);
  const [memberEmail, setMemberEmail] = useState("");
  const [memberRole, setMemberRole] = useState("editor");
  const [memberError, setMemberError] = useState<string | null>(null);
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState("");
  const [sessionError, setSessionError] = useState<string | null>(null);
  const [sendingId, setSendingId] = useState<string | null>(null);

  const load = async () => {
    const res = await api<{ studio: Studio; sessions: Session[]; role: string }>(
      `/api/studios/${studioId}`
    );
    setStudio(res.studio);
    setSessions(res.sessions);
    setMyRole(res.role);
    const m = await api<{ members: StudioMember[] }>(`/api/studios/${studioId}/members`);
    setMembers(m.members);
  };

  const addMember = async () => {
    setMemberError(null);
    try {
      await api(`/api/studios/${studioId}/members`, {
        body: { email: memberEmail.trim(), role: memberRole },
      });
      setMemberEmail("");
      await load();
    } catch (err) {
      setMemberError(err instanceof Error ? err.message : "Could not add member");
    }
  };

  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [studioId]);

  const editorMoving = sessions.some((s) => s.editor_state === "preparing" || s.editor_state === "sending");
  useEffect(() => {
    if (!editorMoving) return;
    const timer = setInterval(() => void load(), 4000);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editorMoving, studioId]);

  const sendToEditor = async (session: Session) => {
    if (!session.send_recording_id) return;
    setSendingId(session.id);
    setSessionError(null);
    try {
      await api(`/api/recordings/${session.send_recording_id}/dealercast`, { body: {} });
      await load();
    } catch (err) {
      setSessionError(err instanceof Error ? err.message : "Could not send this episode to the editor");
    } finally {
      setSendingId(null);
    }
  };

  const createSession = async () => {
    if (!title.trim()) return;
    setBusy(true);
    setSessionError(null);
    try {
      await api(`/api/studios/${studioId}/sessions`, { body: { title: title.trim() } });
      setTitle("");
      await load();
    } catch (err) {
      setSessionError(err instanceof Error ? err.message : "Could not create session");
    } finally {
      setBusy(false);
    }
  };

  const saveTitle = async (sessionId: string) => {
    const next = editTitle.trim();
    if (!next) return;
    setSessionError(null);
    try {
      await api(`/api/sessions/${sessionId}`, { method: "PATCH", body: { title: next } });
      setEditingId(null);
      await load();
    } catch (err) {
      setSessionError(err instanceof Error ? err.message : "Could not rename session");
    }
  };

  const deleteSession = async (session: Session) => {
    if (
      !confirm(
        `Delete "${session.title}"? This removes the session and all of its video and audio. This cannot be undone.`
      )
    ) {
      return;
    }
    setSessionError(null);
    try {
      await api(`/api/sessions/${session.id}`, { method: "DELETE" });
      if (editingId === session.id) setEditingId(null);
      await load();
    } catch (err) {
      setSessionError(err instanceof Error ? err.message : "Could not delete session");
    }
  };

  if (!studio) return <div className="min-h-screen bg-ink p-6 text-sm text-gray-400">Loading…</div>;

  return (
    <div className="min-h-screen bg-ink">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-edge bg-ink px-6 py-3">
        <Link to="/" aria-label="Studios" className="inline-flex">
          <DcLogo size="sm" />
        </Link>
        <Link to="/" className="text-sm text-gray-400 hover:text-white">
          ← Studios
        </Link>
      </header>

      <main className="mx-auto max-w-5xl p-6">
        <h2 className="text-4xl sm:text-5xl">{studio.name}</h2>

        <Card className="mt-6 !rounded-2xl !border-0 !bg-panel ring-1 ring-edge">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500">
            New recording session
          </h3>
          <div className="mt-3 flex flex-col gap-3 sm:flex-row">
            <Input
              placeholder="Session title (e.g. Episode 12 - Guest interview)"
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && void createSession()}
            />
            <Button onClick={() => void createSession()} disabled={busy || !title.trim()}>
              Create
            </Button>
          </div>
          {sessionError && <p className="mt-2 text-sm text-rec">{sessionError}</p>}
        </Card>

        <div className="mt-6 flex flex-col gap-3">
          {sessions.map((session) => (
            <Card
              key={session.id}
              className="flex flex-col gap-4 !rounded-2xl !border-0 !bg-panel ring-1 ring-edge transition-colors hover:ring-accent/50 sm:flex-row sm:items-center sm:justify-between"
            >
              <div className="min-w-0 flex-1">
                {editingId === session.id ? (
                  <div className="flex flex-col gap-2 sm:flex-row">
                    <Input
                      value={editTitle}
                      onChange={(e) => setEditTitle(e.target.value)}
                      onKeyDown={(e) => e.key === "Enter" && void saveTitle(session.id)}
                      aria-label="Session title"
                    />
                    <Button onClick={() => void saveTitle(session.id)} disabled={!editTitle.trim()}>
                      Save
                    </Button>
                    <Button variant="ghost" onClick={() => setEditingId(null)}>
                      Cancel
                    </Button>
                  </div>
                ) : (
                  <Link to={`/sessions/${session.id}`} className="font-semibold hover:text-accent-2">
                    {session.title}
                  </Link>
                )}
                <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-gray-400">
                  <Badge tone={statusTone(session.status)}>{session.status}</Badge>
                  {session.editor_state === "sent" && (
                    <Badge tone="green">
                      Sent to editor{session.editor_public_id ? ` · ${session.editor_public_id}` : ""}
                    </Badge>
                  )}
                  {(session.editor_state === "preparing" || session.editor_state === "sending") && (
                    <Badge tone="yellow">Sending to editor</Badge>
                  )}
                  {session.editor_state === "failed" && (
                    <Badge tone="red">Editor did not accept this</Badge>
                  )}
                  <span>{new Date(session.created_at).toLocaleString()}</span>
                </div>
                {session.editor_state === "failed" && session.editor_error && (
                  <p className="mt-1 text-xs text-rec">{session.editor_error}</p>
                )}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {editingId !== session.id && (
                  <Button
                    variant="ghost"
                    onClick={() => {
                      setEditingId(session.id);
                      setEditTitle(session.title);
                    }}
                  >
                    Rename
                  </Button>
                )}
                <Button variant="danger" onClick={() => void deleteSession(session)}>
                  Delete
                </Button>
                <CopyInviteButton token={session.invite_token} />
                <Button
                  disabled={
                    !session.send_recording_id ||
                    sendingId === session.id ||
                    session.editor_state === "preparing" ||
                    session.editor_state === "sending"
                  }
                  title={
                    session.send_recording_id
                      ? "Send this episode to the DealerCast editor for editing and clip production"
                      : session.editor_state === "sent"
                        ? "This episode is already with the editor"
                        : "Record a take and wait until it is ready"
                  }
                  onClick={() => void sendToEditor(session)}
                >
                  {sendingId === session.id
                    ? "Sending…"
                    : session.editor_state === "sent" && !session.send_recording_id
                      ? "Sent to editor"
                      : session.editor_state === "failed"
                        ? "Send to editor again"
                        : "Send to editor"}
                </Button>
                <Link to={`/sessions/${session.id}`}>
                  <Button variant="ghost">Open session</Button>
                </Link>
                <Link to={`/sessions/${session.id}/room`}>
                  <Button>Enter studio</Button>
                </Link>
              </div>
            </Card>
          ))}
          {sessions.length === 0 && (
            <p className="text-sm text-gray-500">
              No sessions yet - create one, then enter the studio and invite guests.
            </p>
          )}
        </div>

        {/* Team */}
        <Card className="mt-8 !rounded-2xl !border-0 !bg-panel ring-1 ring-edge">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-gray-500">Team</h3>
          <div className="mt-3 flex flex-col gap-2">
            {members.map((m) => (
              <div key={m.id} className="flex flex-col gap-2 rounded-2xl bg-panel-2 px-3 py-2 text-sm sm:flex-row sm:items-center sm:justify-between">
                <span>
                  {m.name} <span className="text-gray-500">· {m.email}</span>
                </span>
                <span className="flex items-center gap-3">
                  <Badge tone={m.role === "owner" ? "blue" : "gray"}>{m.role}</Badge>
                  {myRole === "owner" && (
                    <button
                      className="text-xs text-gray-400 hover:text-rec"
                      onClick={async () => {
                        await api(`/api/studios/${studioId}/members/${m.id}`, { method: "DELETE" }).catch(() => {});
                        await load();
                      }}
                    >
                      Remove
                    </button>
                  )}
                </span>
              </div>
            ))}
          </div>
          {myRole === "owner" && (
            <div className="mt-3 flex flex-col gap-2 sm:flex-row">
              <Input
                placeholder="teammate@example.com"
                value={memberEmail}
                onChange={(e) => setMemberEmail(e.target.value)}
                onKeyDown={(e) => e.key === "Enter" && void addMember()}
              />
              <div className="sm:w-32">
                <Select
                  value={memberRole}
                  onChange={setMemberRole}
                  options={[
                    { value: "editor", label: "Editor" },
                    { value: "owner", label: "Owner" },
                  ]}
                />
              </div>
              <Button onClick={() => void addMember()} disabled={!memberEmail.trim()}>
                Add
              </Button>
            </div>
          )}
          {memberError && <p className="mt-2 text-sm text-rec">{memberError}</p>}
          <p className="mt-2 text-xs text-gray-500">
            Editors can create, rename, and delete sessions, then record, edit, and export.
            Deleting a session removes its video and audio. Owners can also manage the team and
            delete the studio.
          </p>
        </Card>
      </main>
    </div>
  );
}
