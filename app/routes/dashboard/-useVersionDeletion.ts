import { useCallback, useRef, useState } from "react";
import { useConvex, useMutation } from "convex/react";
import { useNavigate } from "@tanstack/react-router";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { getErrorMessage } from "@/lib/errorMessage";
import { projectPath, videoPath } from "@/lib/routes";
import { findPreferredReplacementVideoId } from "@/lib/videoVersionDeletion";
import { prewarmVideo } from "./-video.data";
import type { VideoVersion } from "./-videoVersionSelector";

/** Deletes a version, moving to a remaining one first when it's the one on screen. */
export function useVersionDeletion({
  teamSlug,
  projectId,
  currentVideoId,
  versions,
}: {
  teamSlug: string;
  projectId: Id<"projects"> | undefined;
  currentVideoId: Id<"videos"> | undefined;
  versions: VideoVersion[] | undefined;
}) {
  const convex = useConvex();
  const navigate = useNavigate({});
  const deleteVideo = useMutation(api.videos.remove);
  const deletePendingRef = useRef(false);
  const [deletingVideoId, setDeletingVideoId] = useState<Id<"videos"> | null>(null);
  const [deleteNotice, setDeleteNotice] = useState<{
    tone: "success" | "error";
    message: string;
  } | null>(null);
  const dismissDeleteNotice = useCallback(() => setDeleteNotice(null), []);

  const deleteVersion = useCallback(
    async (versionToDelete: VideoVersion, animateSelectorRow = true, beforeDelete?: () => void) => {
      if (deletePendingRef.current || !currentVideoId || !projectId) return;
      const isCurrentVersion = versionToDelete._id === currentVideoId;
      const versionChangeCopy = animateSelectorRow
        ? versionToDelete.isLatestVersion
          ? " The previous version will become latest."
          : " Later versions will be renumbered."
        : "";
      const destinationCopy = isCurrentVersion
        ? animateSelectorRow
          ? " You will be taken to the nearest remaining version."
          : " You will return to the project."
        : "";
      if (
        !window.confirm(
          `Delete ${versionToDelete.isLatestVersion ? "latest " : ""}version v${versionToDelete.versionNumber}? Its comments and share links will be deleted.${versionChangeCopy}${destinationCopy} This can't be undone.`,
        )
      ) {
        return;
      }

      beforeDelete?.();
      deletePendingRef.current = true;
      setDeletingVideoId(versionToDelete._id);
      setDeleteNotice(null);

      try {
        const requestDelete = () =>
          deleteVideo({ videoId: versionToDelete._id }).then(
            (result) => ({ ok: true as const, result }),
            (error: unknown) => ({ ok: false as const, error }),
          );
        const nonCurrentDeleteRequest = isCurrentVersion ? null : requestDelete();

        if (animateSelectorRow) {
          const reduceMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
          if (!reduceMotion) {
            await new Promise<void>((resolve) => window.setTimeout(resolve, 180));
          }
        }

        const preferredReplacementVideoId =
          isCurrentVersion && animateSelectorRow
            ? findPreferredReplacementVideoId(versions, versionToDelete._id)
            : null;

        if (isCurrentVersion) {
          if (preferredReplacementVideoId) {
            prewarmVideo(convex, {
              teamSlug,
              projectId,
              videoId: preferredReplacementVideoId,
            });
            await navigate({
              to: videoPath(teamSlug, projectId, preferredReplacementVideoId),
              replace: true,
            });
          } else {
            await navigate({
              to: projectPath(teamSlug, projectId),
              replace: true,
            });
          }
        }

        const outcome = await (nonCurrentDeleteRequest ?? requestDelete());
        if (outcome.ok === false) {
          throw outcome.error;
        }

        const result = outcome.result;
        const successMessage = animateSelectorRow
          ? versionToDelete.isLatestVersion
            ? `Version v${versionToDelete.versionNumber} deleted. The previous version is now latest.`
            : `Version v${versionToDelete.versionNumber} deleted. Later versions were renumbered.`
          : "Video deleted. Returning to the project.";
        setDeleteNotice({
          tone: "success",
          message: successMessage,
        });

        if (isCurrentVersion) {
          if (result.replacementVideoId !== preferredReplacementVideoId) {
            if (result.replacementVideoId) {
              prewarmVideo(convex, {
                teamSlug,
                projectId,
                videoId: result.replacementVideoId,
              });
              await navigate({
                to: videoPath(teamSlug, projectId, result.replacementVideoId),
                replace: true,
              });
            } else {
              await navigate({
                to: projectPath(teamSlug, projectId),
                replace: true,
              });
            }
          }
        }
      } catch (error) {
        const message = getErrorMessage(
          error,
          "Couldn't delete that video version. Please try again.",
        );
        if (isCurrentVersion) {
          window.alert(message);
        } else {
          setDeleteNotice({
            tone: "error",
            message,
          });
        }
      } finally {
        deletePendingRef.current = false;
        setDeletingVideoId(null);
      }
    },
    [convex, deleteVideo, navigate, projectId, teamSlug, currentVideoId, versions],
  );

  return { deleteVersion, deletingVideoId, deleteNotice, dismissDeleteNotice };
}
