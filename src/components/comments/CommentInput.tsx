"use client";

import { useRef, useEffect } from "react";
import { useMutation } from "convex/react";
import { api } from "../../../convex/_generated/api";
import { Id } from "../../../convex/_generated/dataModel";
import { Button } from "@/components/ui/button";
import { FormError } from "@/components/ui/form-error";
import { getErrorMessage } from "@/lib/errorMessage";
import { formatTimestamp } from "@/lib/utils";
import { ComposerDrawing } from "@/components/drawing/ComposerDrawing";
import type { FrameDrawing } from "@/components/drawing/useFrameDrawing";
import { Send, X } from "lucide-react";
import { useCommentDraft, type CommentDraft } from "./useCommentDraft";

interface CommentInputProps {
  videoId: Id<"videos">;
  timestampSeconds: number;
  parentId?: Id<"comments">;
  onSubmit?: () => void;
  onCancel?: () => void;
  // Called when the person starts writing; the video page pauses the player
  // here so the note lands on the frame they were looking at.
  onStart?: () => void;
  autoFocus?: boolean;
  placeholder?: string;
  showTimestamp?: boolean;
  variant?: "default" | "seamless";
  /** Lets the note carry a drawing on the frame. */
  drawing?: FrameDrawing["composer"];
  /** From the page, when more than one place on it shows this comment. */
  draft?: CommentDraft;
}

export function CommentInput({
  videoId,
  timestampSeconds,
  parentId,
  onSubmit,
  onCancel,
  onStart,
  autoFocus = false,
  placeholder,
  showTimestamp = false,
  variant = "default",
  drawing,
  draft,
}: CommentInputProps) {
  const ownDraft = useCommentDraft(videoId);
  const { text, error, sending, update } = draft ?? ownDraft;
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const createComment = useMutation(api.comments.create);

  const defaultPlaceholder = showTimestamp
    ? `Comment at ${formatTimestamp(timestampSeconds)}...`
    : "Add a comment...";
  const finalPlaceholder = placeholder || defaultPlaceholder;

  useEffect(() => {
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = `${textareaRef.current.scrollHeight}px`;
    }
  }, [text]);

  const submitComment = async () => {
    if (!text.trim() || sending) return;

    update({ sending: true, error: null, time: timestampSeconds });
    drawing?.setLocked(true);
    try {
      await createComment({
        videoId,
        text: text.trim(),
        timestampSeconds,
        parentId,
        ...drawing?.result(),
      });
      update({ text: "" });
      drawing?.stop();
      onSubmit?.();
    } catch (error) {
      update({ error: getErrorMessage(error, "Couldn't post your comment. Try again.") });
    } finally {
      update({ sending: false });
      drawing?.setLocked(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    await submitComment();
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === "Enter" && !e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey) {
      e.preventDefault();
      void submitComment();
    }
    if (e.key === "Escape" && !sending) {
      onCancel?.();
    }
  };

  return (
    <form
      onSubmit={handleSubmit}
      className={
        variant === "seamless" ? "relative w-full bg-[#f0f0e8]" : "relative w-full pr-1 pb-1"
      }
    >
      <FormError
        message={error}
        className={variant === "seamless" ? "px-4 pt-3 text-xs" : "pb-2 text-xs"}
      />
      {drawing?.active && <ComposerDrawing drawing={drawing} />}
      <textarea
        ref={textareaRef}
        value={text}
        readOnly={sending}
        onChange={(e) => update({ text: e.target.value, time: timestampSeconds })}
        onKeyDown={handleKeyDown}
        onFocus={onStart}
        placeholder={finalPlaceholder}
        autoFocus={autoFocus}
        className={
          variant === "seamless"
            ? "block max-h-64 min-h-[100px] w-full resize-none border-0 bg-transparent px-4 pt-4 pb-12 font-sans text-sm leading-relaxed text-[#1a1a1a] transition-all outline-none placeholder:text-[#888] focus:ring-0"
            : "block max-h-64 min-h-[100px] w-full resize-none border-2 border-[#1a1a1a] bg-[#f0f0e8] px-3 pt-3 pb-12 font-sans text-sm leading-relaxed text-[#1a1a1a] shadow-[4px_4px_0px_0px_var(--shadow-color)] transition-all outline-none placeholder:text-[#888] focus:translate-x-[2px] focus:translate-y-[2px] focus:shadow-[2px_2px_0px_0px_var(--shadow-color)] focus:ring-0"
        }
        rows={3}
      />
      {drawing && !drawing.active && (
        <ComposerDrawing drawing={drawing} className="absolute bottom-3 left-3" />
      )}
      <div
        className={
          variant === "seamless"
            ? "absolute right-3 bottom-3 flex items-center gap-2"
            : "absolute right-3 bottom-3 flex items-center gap-2"
        }
      >
        {onCancel && (
          <Button
            type="button"
            variant={variant === "seamless" ? "ghost" : "outline"}
            size="icon"
            className="h-8 w-8 shrink-0"
            disabled={sending}
            onClick={onCancel}
          >
            <X className="h-4 w-4" />
          </Button>
        )}
        <Button
          type="submit"
          variant={variant === "seamless" ? "ghost" : "primary"}
          size="icon"
          className="h-8 w-8 shrink-0 disabled:opacity-50"
          disabled={!text.trim() || sending}
        >
          <Send className="h-4 w-4" />
        </Button>
      </div>
    </form>
  );
}
