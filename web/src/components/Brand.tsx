/** The DealerCast Studio mark: the DC mic logo beside the name, for headers. */
export function DcLogo({ size = "md" }: { size?: "sm" | "md" | "lg" }) {
  const markH = { sm: "h-8", md: "h-10", lg: "h-14" }[size];
  const name = { sm: "text-[13px]", md: "text-[15px]", lg: "text-[18px]" }[size];
  return (
    <span className="inline-flex items-center gap-3">
      <img src="/brand/dealercast-mark.png" alt="" className={`${markH} w-auto`} />
      <span className="flex flex-col gap-px">
        <span className={`font-display uppercase leading-none tracking-wide text-white ${name}`}>The DealerCast</span>
        <span className="text-[10px] font-semibold uppercase tracking-[0.25em] text-accent">Studio</span>
      </span>
    </span>
  );
}

/** The full logo with name and tagline, for the sign-in page. */
export function DcLogoFull({ className = "" }: { className?: string }) {
  return <img src="/brand/dealercast-logo.png" alt="The DealerCast: Old guys know sh*%" className={`w-auto max-w-full self-start object-contain ${className}`} />;
}

/** Where the DealerCast content queue lives (V8 board). Override with VITE_DEALERCAST_QUEUE_URL at build. */
export const CONTENT_QUEUE_URL: string =
  (import.meta.env.VITE_DEALERCAST_QUEUE_URL as string | undefined) || "https://v8.bdcb-tasks.work/dealercast";
