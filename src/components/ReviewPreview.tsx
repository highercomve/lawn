const ACTIVE_PIN = 2;

// A drawn preview of the review screen: one shot, the client's note pinned to
// the thing it's about, and the same note on the scrubber and in the list.
export function ReviewPreview({
  description,
  commentCount,
  comments,
}: {
  description: string;
  commentCount: string;
  comments: readonly { pin: number; time: string; who: string; text: string }[];
}) {
  return (
    <figure
      aria-label={description}
      className="border-2 border-[#1a1a1a] bg-white shadow-[8px_8px_0px_0px_var(--shadow-color)] md:shadow-[12px_12px_0px_0px_var(--shadow-color)]"
    >
      <div className="hidden items-center justify-between border-b-2 border-[#1a1a1a] px-3.5 py-2.5 text-xs font-bold md:flex">
        <span>norte-brand-film_v3.mp4</span>
        <span className="font-semibold text-[#5c5c56]">{commentCount}</span>
      </div>
      <div
        aria-hidden="true"
        className="relative aspect-[16/7] overflow-hidden md:aspect-video"
        style={{
          background: "linear-gradient(180deg, #e9b77a 0%, #d98f5c 48%, #7a4a34 49%, #3b2a22 100%)",
        }}
      >
        <div className="absolute top-[16%] left-[14%] aspect-square w-[9%] rounded-full bg-[#f6dca8] opacity-90" />
        <div className="absolute right-[12%] bottom-[22%] flex h-[38%] w-[38%] items-center justify-center border-[3px] border-[#1a1a1a] bg-[#f0f0e8]">
          <span className="text-[clamp(14px,3.2vw,30px)] font-black tracking-tighter text-[#1a1a1a]">
            NORTE.
          </span>
        </div>
        <div className="absolute right-[10%] bottom-[19%] h-[44%] w-[42%] border-2 border-dashed border-[#7cb87c]" />
        <span className="absolute right-[6%] bottom-[56%] flex size-7 items-center justify-center rounded-full border-2 border-[#1a1a1a] bg-[#7cb87c] text-xs font-black md:size-[30px] md:text-[13px]">
          {ACTIVE_PIN}
        </span>
      </div>
      <div className="flex items-center gap-3 bg-[#1a1a1a] px-3.5 py-2.5 text-xs text-[#f0f0e8]">
        <span>01:12</span>
        <div className="relative h-1.5 flex-1 bg-[#4a4a46]">
          <div className="absolute inset-y-0 left-0 w-[46%] bg-[#7cb87c]" />
          <i className="absolute -top-[7px] left-[15%] hidden size-5 -translate-x-1/2 items-center justify-center rounded-full border-2 border-[#f0f0e8] bg-[#1a1a1a] text-[10px] font-black text-[#f0f0e8] not-italic md:flex">
            1
          </i>
          <i className="absolute -top-[7px] left-[46%] flex size-5 -translate-x-1/2 items-center justify-center rounded-full border-2 border-[#1a1a1a] bg-[#7cb87c] text-[10px] font-black text-[#1a1a1a] not-italic">
            {ACTIVE_PIN}
          </i>
        </div>
        <span>02:36</span>
      </div>
      <div className="px-3.5 pt-1 pb-3 md:pt-1.5 md:pb-3.5">
        {comments.map((comment) => {
          const active = comment.pin === ACTIVE_PIN;
          return (
            <div
              key={comment.pin}
              className={`grid-cols-[auto_1fr] gap-3 border-b border-[#d8d8d0] py-3 text-[13px] leading-snug last:border-b-0 ${active ? "grid" : "hidden md:grid"}`}
            >
              <code
                className={`flex h-fit items-center gap-1.5 px-1.5 py-0.5 text-xs font-extrabold ${active ? "bg-[#7cb87c] text-[#1a1a1a]" : "bg-[#1a1a1a] text-[#f0f0e8]"}`}
              >
                <span aria-hidden="true">{comment.pin}</span>
                {comment.time}
              </code>
              <div>
                <div className="mb-0.5 text-[11px] font-extrabold tracking-widest text-[#2d5a2d] uppercase">
                  {comment.who}
                </div>
                {comment.text}
              </div>
            </div>
          );
        })}
      </div>
    </figure>
  );
}
