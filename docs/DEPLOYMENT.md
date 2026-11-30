# Deploying Tributary with real remote guests

Two things separate "works on my machine" from "works with a guest in another city":

1. **HTTPS** — browsers only expose camera/microphone (and screen capture) in a secure context.
   `localhost` is exempt, which is why local dev works without it.
2. **TURN** — the live call is peer-to-peer. STUN (the default) punches through most home NATs,
   but symmetric NATs and strict corporate firewalls need a TURN relay or the call won't connect.
   (Recording is unaffected either way — it's captured locally and uploaded over HTTPS — but
   guests need the live call to have a conversation.)

## 1. Build and run the server

```bash
pnpm build
PORT=4100 pnpm start   # serves API + WS + the built web app on one port
```

Optional environment:

| Var | Purpose | Default |
|---|---|---|
| `PORT` | listen port | `4100` |
| `TRIBUTARY_DATA_DIR` | media/chunk/db storage | `./data` |
| `ICE_SERVERS` | JSON array of RTCIceServer for STUN/TURN | Google STUN |
| `LIVEKIT_URL` / `LIVEKIT_API_KEY` / `LIVEKIT_API_SECRET` | enable SFU mode for >6 participants | unset (mesh) |
| `TRANSCRIBE_URL` / `TRANSCRIBE_API_KEY` / `TRANSCRIBE_MODEL` | faster-whisper server (`deploy/speaches/compose.yaml`), e.g. `http://127.0.0.1:8000/v1`; each person's track is transcribed separately | unset: local `whisper-cli`; model `Systran/faster-whisper-small` |
| `FFMPEG_PATH` / `FFPROBE_PATH` | binaries | `ffmpeg` / `ffprobe` on PATH |
| `DEALERCAST_CM_URL` / `DEALERCAST_CM_TOKEN` | Content Machine base URL and an operator API token for the DealerCast tenant; turns on **Send to DealerCast** | unset: button disabled |
| `DEALERCAST_ORGANIZATION` / `DEALERCAST_SERIES` | only if the DealerCast tenant has more than one series | unset: the tenant's only series |
| `TRIBUTARY_PUBLIC_URL` | https address guest invite and watch links use (e.g. `https://studio.thedealercast.com`) | unset: the address the page was opened on |

## 2. HTTPS reverse proxy (Caddy — easiest)

```
# Caddyfile
studio.example.com {
    reverse_proxy localhost:4100
}
```

Caddy provisions Let's Encrypt automatically and proxies WebSockets without extra config.
nginx works too — just ensure `Upgrade`/`Connection` headers are forwarded for `/ws`.

### The DealerCast Studio: `studio.thedealercast.com`

The studio is branded as **The DealerCast Studio** and served on two names by the same process:

| Address | Who uses it |
|---|---|
| `https://studio.thedealercast.com` | Hosts opening the studio directly; every guest invite and watch link |
| `https://tributary.bdcb-tasks.work` | The studio embedded in V8 (`v8.bdcb-tasks.work/studio`). Same site as V8, so its sign-in cookie keeps working inside V8's frame. Browsers drop `SameSite=Lax` cookies in a frame from another site, so moving the embed to `thedealercast.com` would break its automatic sign-in. |

1. **DNS** at the `thedealercast.com` DNS host: an `A` record `studio` → the VM's public IP (or a `CNAME` to the tunnel hostname if the VM is behind Cloudflare Tunnel). The WordPress site on the apex is unaffected.
2. **Proxy** on the VM, next to the existing site block:
   ```
   studio.thedealercast.com {
       reverse_proxy localhost:4100
   }
   ```
   (Cloudflare Tunnel: add a public hostname `studio.thedealercast.com` → `http://localhost:4100`.) Camera and microphone only work over HTTPS.
3. **Links**: add `TRIBUTARY_PUBLIC_URL=https://studio.thedealercast.com` to `/etc/tributary/tributary.env`, then `sudo systemctl restart tributary`. Set it only once step 2 answers, or invite links will point at an address that is not up yet.
4. **Check**: `curl -fsS https://studio.thedealercast.com/api/health` and `curl -fsS https://studio.thedealercast.com/api/config` (shows the public address).

**Quick alternatives without a public server:**
- **Tailscale Funnel**: `tailscale funnel 4100` → public HTTPS URL.
- **cloudflared**: `cloudflared tunnel --url http://localhost:4100`.

Both are fine for real sessions; uploads and WS traffic ride the tunnel.

## 3. TURN relay (coturn)

On any small VPS with a public IP:

```bash
apt install coturn
```

`/etc/turnserver.conf`:

```
listening-port=3478
fingerprint
use-auth-secret
static-auth-secret=CHANGE_ME_LONG_RANDOM
realm=studio.example.com
# relay ports
min-port=49152
max-port=65535
```

Then point Tributary at it:

```bash
export ICE_SERVERS='[
  {"urls":["stun:stun.l.google.com:19302"]},
  {"urls":"turn:turn.example.com:3478","username":"tributary","credential":"CHANGE_ME_LONG_RANDOM"}
]'
```

> coturn's `use-auth-secret` mode expects time-limited HMAC credentials; for a small private
> deployment you can use `lt-cred-mech` + `user=tributary:password` instead, which matches the
> static username/credential shown above. Managed alternatives: Cloudflare Calls TURN, Twilio
> NTS, or metered.ca — all hand you an `iceServers` JSON you can paste into `ICE_SERVERS`.

## 4. Scaling the live call: LiveKit SFU (optional)

The default mesh call is fine to ~6 participants. Past that, run LiveKit and Tributary
switches media transport automatically — signaling, recording, and uploads are unchanged.

Local/dev:

```bash
brew install livekit
livekit-server --dev        # ws://localhost:7880, key=devkey secret=secret
LIVEKIT_URL=ws://localhost:7880 LIVEKIT_API_KEY=devkey LIVEKIT_API_SECRET=secret pnpm start
```

Production: self-host livekit-server (docker or binary; needs its own domain/ports per
LiveKit's docs) or use LiveKit Cloud — either way, set the three env vars and restart.
Clients discover the mode from `/api/rtc-config`; no client config needed.

## 5. Checklist for a real session

- [ ] `https://studio.example.com` loads and you can sign in
- [ ] Lobby shows camera preview (proves secure context)
- [ ] Two devices on *different networks* can see/hear each other (proves STUN/TURN)
- [ ] Record 30s, stop, both sides reach "All uploads complete"
- [ ] Tracks reach **ready** and downloads play

## Notes

- SQLite + local disk means **one server instance**; put it on the box with the storage.
- Media directories can get large: `data/chunks` is temporary (deleted after assembly is safe to
  automate later), `data/media` holds originals + deliverables, `data/exports` holds mixes.
- The mesh call is comfortable to ~6 participants; beyond that an SFU (LiveKit) is the plan.
