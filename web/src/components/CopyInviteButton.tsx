import { useState } from "react";
import { copyText } from "../lib/copyText";
import { publicOrigin } from "../lib/publicUrl";
import { Button, Input } from "./ui";

export function inviteUrl(token: string): string {
  return `${publicOrigin()}/join/${token}`;
}

/** Copies the guest link. If the browser refuses, the link is shown so it can be copied by hand. */
export function CopyInviteButton({ token }: { token: string }) {
  const [label, setLabel] = useState("Copy invite link");
  const [shown, setShown] = useState<string | null>(null);
  const url = inviteUrl(token);

  return (
    <span className="flex min-w-0 flex-col items-stretch gap-2 sm:items-end">
      <Button
        type="button"
        variant="ghost"
        title="Copy the guest invite link"
        onClick={() => {
          void copyText(url).then((ok) => {
            if (ok) {
              setShown(null);
              setLabel("Copied");
              window.setTimeout(() => setLabel("Copy invite link"), 2000);
              return;
            }
            setLabel("Copy invite link");
            setShown(url);
          });
        }}
      >
        {label}
      </Button>
      {shown && (
        <Input
          readOnly
          value={shown}
          aria-label="Invite link"
          onFocus={(e) => e.currentTarget.select()}
          className="sm:w-80"
        />
      )}
    </span>
  );
}
