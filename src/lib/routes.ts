export function dashboardHomePath() {
  return "/dashboard";
}

export function teamHomePath(teamSlug: string) {
  return `/dashboard/${teamSlug}`;
}

export function teamSettingsPath(teamSlug: string) {
  return `/dashboard/${teamSlug}/settings`;
}

export function projectPath(teamSlug: string, projectId: string) {
  return `/dashboard/${teamSlug}/${projectId}`;
}

export function projectAssetsPath(teamSlug: string, projectId: string, folderId?: string) {
  const root = `/dashboard/${teamSlug}/${projectId}/assets`;
  return folderId ? `${root}/${folderId}` : root;
}

export function scriptPath(teamSlug: string, projectId: string, scriptId: string) {
  return `/dashboard/${teamSlug}/${projectId}/scripts/${scriptId}`;
}

export function videoPath(teamSlug: string, projectId: string, videoId: string) {
  return `/dashboard/${teamSlug}/${projectId}/${videoId}`;
}

export function watchPath(publicId: string) {
  return `/watch/${publicId}`;
}
