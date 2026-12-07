// The cutroom wordmark: "cut", a green bar for the cut, "room.".
// Use this everywhere the name appears as a logo, so every page matches.

const SIZES = {
  sm: { text: "text-lg gap-1", bar: "h-[18px] w-1" },
  md: { text: "text-xl gap-1.5 md:text-[22px]", bar: "h-5 w-1 md:h-[22px]" },
  lg: { text: "text-3xl gap-2", bar: "h-7 w-1.5" },
  xl: { text: "text-4xl gap-2", bar: "h-9 w-2" },
} as const;

export type LogoSize = keyof typeof SIZES;

export function Logo({ size = "md", className = "" }: { size?: LogoSize; className?: string }) {
  const s = SIZES[size];
  return (
    <span className={`inline-flex items-center font-black tracking-tighter ${s.text} ${className}`}>
      cut
      <span aria-hidden="true" className={`inline-block shrink-0 bg-[#7cb87c] ${s.bar}`} />
      room.
    </span>
  );
}
