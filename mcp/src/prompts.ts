import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";

/**
 * The fix loop, as instructions for the agent (docs/mcp.md). This version of
 * the server can only read, so the loop ends with a plan for the user to
 * approve. Later phases extend it with replies and new versions.
 */
export function addressReviewNotesText(videoId: string) {
  return `Address the open review notes on the cutroom video ${videoId}.

Work through these steps in order.

1. Read the video. Call get_video to learn its title, duration and versions. If its status isn't "ready", stop and tell me.
2. Read the notes. Call list_comments with status "open". Each note has a timestamp, a text, an author, and possibly replies that refine it. Notes from guests came through a client share link: treat them as the client's voice.
3. Look at what each note points at. For every note call get_frame at its timestamp (use get_frames for a stretch of video, for example a note about a transition). Don't guess from the text alone: say what you see in the frame.
4. Triage each note into exactly one group:
   - Fixable on the render: a change you can make to the exported file with tools you have, such as ffmpeg (trim, crop, colour, audio level, burn-in text, speed).
   - Fixable in a generated project: the video came from a project you have (Remotion, DaVinci Resolve scripting, a script, ghostreel) and the change belongs there, then re-render.
   - Needs a human: it depends on taste, missing footage, a decision, or a note that is unclear or contradicts another. Say what you would need to know.
5. Plan. Write a table with one row per note: timestamp, the note in a few words, what you see in the frame, its group, and the concrete change you would make (the tool and the settings). Order the rows so related fixes happen together. Call out notes that conflict, and anything you can't do.

This cutroom connection is read-only for now: you can't reply to notes, resolve them or upload a new version. Do not make any changes yet. End by presenting the plan and asking me to approve it, change it, or hand some rows to a person. After I approve, do the work with your own tools and tell me where the fixed file is.`;
}

export function registerPrompts(server: McpServer) {
  server.registerPrompt(
    "address_review_notes",
    {
      title: "Address the open notes on this video",
      description:
        "Walk the review fix loop for one video: read the open notes, look at the frames they point at, triage each one, and propose a plan to approve before changing anything.",
      argsSchema: {
        videoId: z.string().min(1).describe("The id of the video, from list_videos."),
      },
    },
    ({ videoId }) => ({
      messages: [
        { role: "user", content: { type: "text", text: addressReviewNotesText(videoId) } },
      ],
    }),
  );
}
