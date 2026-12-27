import { CommentText } from "@/components/comments/CommentText";
import { formatRelativeTime, formatTimestamp } from "@/lib/utils";

type PublicNote = {
  _id: string;
  userName: string;
  text: string;
  timestampSeconds: number;
};

type PublicComment = PublicNote & {
  _creationTime: number;
  replies: PublicNote[];
};

function TimestampButton({
  timestampSeconds,
  onSeek,
}: {
  timestampSeconds: number;
  onSeek: (seconds: number) => void;
}) {
  return (
    <button
      type="button"
      className="font-mono text-xs text-[#2d5a2d] hover:text-[#1a1a1a]"
      onClick={() => onSeek(timestampSeconds)}
    >
      {formatTimestamp(timestampSeconds)}
    </button>
  );
}

/** The read-only discussion on the share and watch pages. */
export function PublicCommentList({
  comments,
  onSeek,
  showAge = true,
}: {
  comments: PublicComment[] | undefined;
  onSeek: (seconds: number) => void;
  showAge?: boolean;
}) {
  if (comments === undefined) {
    return <p className="text-sm text-[#888]">Loading comments...</p>;
  }
  if (comments.length === 0) {
    return <p className="text-sm text-[#888]">No comments yet.</p>;
  }

  return (
    <div className="space-y-3">
      {comments.map((comment) => (
        <article key={comment._id} className="border-2 border-[#1a1a1a] bg-[#f0f0e8] p-3">
          <div className="flex items-center justify-between gap-2">
            <div className="text-sm font-bold text-[#1a1a1a]">{comment.userName}</div>
            <TimestampButton timestampSeconds={comment.timestampSeconds} onSeek={onSeek} />
          </div>
          <p className="mt-1 text-sm break-words whitespace-pre-wrap text-[#1a1a1a]">
            <CommentText text={comment.text} />
          </p>
          {showAge ? (
            <p className="mt-1 text-[11px] text-[#888]">
              {formatRelativeTime(comment._creationTime)}
            </p>
          ) : null}

          {comment.replies.length > 0 ? (
            <div className="mt-3 ml-4 space-y-2 border-l-2 border-[#1a1a1a] pl-3">
              {comment.replies.map((reply) => (
                <div key={reply._id} className="text-sm">
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-bold text-[#1a1a1a]">{reply.userName}</span>
                    <TimestampButton timestampSeconds={reply.timestampSeconds} onSeek={onSeek} />
                  </div>
                  <p className="break-words whitespace-pre-wrap text-[#1a1a1a]">
                    <CommentText text={reply.text} />
                  </p>
                </div>
              ))}
            </div>
          ) : null}
        </article>
      ))}
    </div>
  );
}
