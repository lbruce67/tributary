import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { api, type User } from "../lib/api";
import { Button, Input } from "../components/ui";
import { DcLogoFull } from "../components/Brand";

export function AuthPage({ onAuthed }: { onAuthed: (user: User) => void }) {
  const [mode, setMode] = useState<"login" | "register">("login");
  const [email, setEmail] = useState("");
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const navigate = useNavigate();

  const submit = async () => {
    setError(null);
    setBusy(true);
    try {
      const path = mode === "login" ? "/api/auth/login" : "/api/auth/register";
      const body = mode === "login" ? { email, password } : { email, name, password };
      const res = await api<{ user: User }>(path, { body });
      onAuthed(res.user);
      navigate("/");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex min-h-screen flex-wrap bg-ink">
      <section className="flex min-w-0 flex-[999_1_560px] flex-col justify-between gap-12 border-edge px-8 py-10 sm:px-16 sm:py-14 lg:border-r">
        <DcLogoFull className="h-40 sm:h-48" />
        <div className="flex max-w-2xl flex-col gap-5">
          <p className="text-sm font-medium uppercase tracking-[0.15em] text-gray-300">Auto retail raw</p>
          <p className="dc-grad-text font-display text-6xl leading-[0.98] uppercase sm:text-7xl lg:text-[88px]">
            Real talk.
            <br />
            Real legends.
            <br />
            No B.S.
          </p>
          <p className="max-w-lg text-lg leading-relaxed text-gray-300">
            Record the show here: every host and guest on their own track, in full quality, straight into the
            DealerCast content queue.
          </p>
        </div>
        <p className="text-sm text-gray-500">Rob Mudd · Larry Bruce · Jason Harris</p>
      </section>
      <section className="flex min-w-0 flex-[1_1_440px] items-center justify-center bg-[#0b0b0b] px-8 py-12 sm:px-14">
        <form
          className="flex w-full max-w-sm flex-col gap-4"
          aria-label={mode === "login" ? "Sign in" : "Create account"}
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="flex flex-col gap-2">
            <h1 className="text-4xl">{mode === "login" ? "Sign in to the studio" : "Create your host account"}</h1>
            <p className="text-sm text-gray-400">
              {mode === "login"
                ? "Same email and password as v8.bdcb-tasks."
                : "Set up your host account and start recording."}
            </p>
          </div>
          {mode === "register" && (
            <label className="flex flex-col gap-1.5 text-sm font-semibold text-gray-300">
              Your name
              <Input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" className="!h-12 !text-base" />
            </label>
          )}
          <label className="flex flex-col gap-1.5 text-sm font-semibold text-gray-300">
            Email
            <Input
              type="email"
              placeholder="you@thedealercast.com"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              autoComplete="email"
              className="!h-12 !text-base"
            />
          </label>
          <label className="flex flex-col gap-1.5 text-sm font-semibold text-gray-300">
            Password
            <Input
              type="password"
              placeholder="8+ characters"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              autoComplete={mode === "login" ? "current-password" : "new-password"}
              className="!h-12 !text-base"
            />
          </label>
          {error && (
            <p role="alert" className="text-sm text-rec">
              {error}
            </p>
          )}
          <Button type="submit" className="!h-13 w-full !text-lg" disabled={busy}>
            {mode === "login" ? "Sign in" : "Create account"}
          </Button>
          <button
            type="button"
            onClick={() => setMode(mode === "login" ? "register" : "login")}
            className="min-h-11 text-sm text-gray-400 hover:text-white"
          >
            {mode === "login" ? (
              <>
                New here? <span className="text-accent">Create an account</span>
              </>
            ) : (
              <>
                Have an account? <span className="text-accent">Sign in</span>
              </>
            )}
          </button>
        </form>
      </section>
    </div>
  );
}
