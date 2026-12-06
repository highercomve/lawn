// The shapes cutroom's Convex queries return (only the fields used here), and
// the leaner, model-friendly shapes the tools hand back. Internal ids of
// people (Clerk ids) and storage keys never leave this file's outputs.
import { formatTimestamp, isoTime, roundSeconds } from "./time";

export type RawTeam = { _id: string; name: string; slug: string; role: string };

export type RawFolder = {
  _id: string;
  name: string;
  description?: string;
  parentId?: string;
  videoCount: number;
  subfolderCount: number;
  videoCountIsCapped?: boolean;
  subfolderCountIsCapped?: boolean;
};

export type RawVideo = {
  _id: string;
  projectId: string;
  title: string;
  description?: string;
  status: string;
  workflowStatus: string;
  duration?: number;
  fileSize?: number;
  contentType?: string;
  uploaderName?: string;
  versionNumber?: number;
  isLatestVersion?: boolean;
  commentCount?: number;
  commentCountIsCapped?: boolean;
  visibility?: string;
  _creationTime: number;
};

export type RawVersion = {
  _id: string;
  title: string;
  status: string;
  versionNumber: number;
  isLatestVersion: boolean;
  createdAt: number;
};

export type RawComment = {
  _id: string;
  _creationTime: number;
  text: string;
  timestampSeconds: number;
  resolved: boolean;
  userName: string;
  isGuest?: boolean;
  replies?: RawComment[];
};

export type RawInboxItem = {
  commentId: string;
  videoId: string;
  videoTitle: string;
  projectId: string;
  projectName: string;
  teamName: string;
  teamSlug: string;
  authorName: string;
  isGuest: boolean;
  text: string;
  timestampSeconds: number;
  createdAt: number;
  webPath: string;
};

export function shapeFolder(folder: RawFolder) {
  return {
    id: folder._id,
    name: folder.name,
    ...(folder.description ? { description: folder.description } : {}),
    videoCount: folder.videoCount,
    subfolderCount: folder.subfolderCount,
    ...(folder.videoCountIsCapped || folder.subfolderCountIsCapped
      ? { countsAreCapped: true }
      : {}),
  };
}

export function shapeVideoSummary(video: RawVideo) {
  return {
    id: video._id,
    title: video.title,
    status: video.status,
    workflowStatus: video.workflowStatus,
    ...(video.versionNumber ? { versionNumber: video.versionNumber } : {}),
    ...(video.duration !== undefined
      ? { durationSeconds: roundSeconds(video.duration), duration: formatTimestamp(video.duration) }
      : {}),
    commentCount: video.commentCount ?? 0,
    ...(video.commentCountIsCapped ? { commentCountIsCapped: true } : {}),
    uploadedBy: video.uploaderName ?? "Unknown",
    createdAt: isoTime(video._creationTime),
  };
}

function shapeAuthor(comment: RawComment) {
  return { name: comment.userName, isGuest: comment.isGuest === true };
}

export function shapeThread(thread: RawComment) {
  return {
    id: thread._id,
    timestampSeconds: roundSeconds(thread.timestampSeconds),
    timestamp: formatTimestamp(thread.timestampSeconds),
    text: thread.text,
    author: shapeAuthor(thread),
    resolved: thread.resolved,
    createdAt: isoTime(thread._creationTime),
    replies: (thread.replies ?? []).map((reply) => ({
      id: reply._id,
      text: reply.text,
      author: shapeAuthor(reply),
      createdAt: isoTime(reply._creationTime),
    })),
  };
}

export function shapeInboxItem(item: RawInboxItem, publicUrl?: string) {
  return {
    commentId: item.commentId,
    text: item.text,
    timestampSeconds: roundSeconds(item.timestampSeconds),
    timestamp: formatTimestamp(item.timestampSeconds),
    author: { name: item.authorName, isGuest: item.isGuest },
    video: { id: item.videoId, title: item.videoTitle },
    project: { id: item.projectId, name: item.projectName },
    team: { name: item.teamName, slug: item.teamSlug },
    createdAt: isoTime(item.createdAt),
    // Pass this as `since` to get_inbox to see only newer notes.
    createdAtMs: item.createdAt,
    ...(publicUrl ? { url: `${publicUrl}${item.webPath}` } : {}),
  };
}
