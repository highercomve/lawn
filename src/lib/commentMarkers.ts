type Marker = {
  _id: string;
  timestampSeconds: number;
  resolved: boolean;
};

/** Every note and reply of a review, as marks on the player's timeline. */
export function getCommentMarkers(
  comments: ReadonlyArray<Marker & { replies: readonly Marker[] }> | undefined,
): Marker[] {
  return (comments ?? []).flatMap((comment) =>
    [comment, ...comment.replies].map(({ _id, timestampSeconds, resolved }) => ({
      _id,
      timestampSeconds,
      resolved,
    })),
  );
}
