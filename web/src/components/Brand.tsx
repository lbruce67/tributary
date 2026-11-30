import { useState } from "react";

/**
 * The DealerCast Studio mark. Shows the real logo when web/public/brand/dealercast-logo.png is present,
 * otherwise the type lockup (gradient "DC", THE DEALERCAST, STUDIO) from the approved design.
 */
export function DcLogo({ size = "md" }: { size?: "sm" | "md" | "lg" }) {
  const [imgFailed, setImgFailed] = useState(false);
  const mark = { sm: "text-[28px]", md: "text-[34px]", lg: "text-[44px]" }[size];
  const name = { sm: "text-[13px]", md: "text-[15px]", lg: "text-[18px]" }[size];
  const imgH = { sm: "h-8", md: "h-10", lg: "h-14" }[size];
  if (!imgFailed) {
    return (
      <img
        src="/brand/dealercast-logo.png"
        alt="The DealerCast Studio"
        className={`${imgH} w-auto`}
        onError={() => setImgFailed(true)}
      />
    );
  }
  return (
    <span className="inline-flex items-center gap-3" aria-label="The DealerCast Studio" role="img">
      <span className={`dc-grad-text font-display leading-none ${mark}`} aria-hidden="true">DC</span>
      <span className="flex flex-col gap-px" aria-hidden="true">
        <span className={`font-display uppercase leading-none tracking-wide text-white ${name}`}>The DealerCast</span>
        <span className="text-[10px] font-semibold uppercase tracking-[0.25em] text-accent">Studio</span>
      </span>
    </span>
  );
}

/** Where the DealerCast content queue lives (V8 board). Override with VITE_DEALERCAST_QUEUE_URL at build. */
export const CONTENT_QUEUE_URL: string =
  (import.meta.env.VITE_DEALERCAST_QUEUE_URL as string | undefined) || "https://v8.bdcb-tasks.work/dealercast";
