import { useCallback, useEffect, useRef, useState } from "react";
import { useMutation } from "convex/react";
import { api } from "@convex/_generated/api";
import { useShareData } from "./-share.data";

type ShareData = ReturnType<typeof useShareData>;

type GrantRequest = {
  shareToken: string;
  requestId: number;
  /** The new grant, or null when the link didn't open. */
  answer: Promise<string | null>;
};

export const LINK_ENDED_MESSAGE = "Your access to this link has ended. Open the link again.";
const OPEN_FAILED_MESSAGE = "Unable to open this shared video. Please try again.";

/**
 * The access a share link gives, and what can be seen with it. A grant lasts a
 * day: when it ends, a link without a password gets one new grant by itself,
 * and the page keeps showing the video meanwhile.
 */
export function useShareGrant(token: string) {
  const issueAccessGrant = useMutation(api.shareLinks.issueAccessGrant);
  const [accessGrant, setAccessGrant] = useState<{
    shareToken: string;
    grantToken: string;
  } | null>(null);
  const grantToken = accessGrant?.shareToken === token ? accessGrant.grantToken : null;
  const [hasAttemptedAutoGrant, setHasAttemptedAutoGrant] = useState(false);
  const [grantError, setGrantError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState(false);
  const [isRequesting, setIsRequesting] = useState(false);
  const requestRef = useRef<GrantRequest | null>(null);
  const requestIdRef = useRef(0);

  const { shareInfo, videoData, comments } = useShareData({ token, grantToken });

  // What the last working grant showed. Without this the player would go away
  // and start over while an ended grant is replaced.
  const [lastSeen, setLastSeen] = useState<{
    shareToken: string;
    grantToken: string;
    videoData: NonNullable<ShareData["videoData"]>;
    comments: ShareData["comments"];
  } | null>(null);
  if (
    grantToken &&
    videoData &&
    (lastSeen?.grantToken !== grantToken ||
      lastSeen.videoData !== videoData ||
      lastSeen.comments !== comments)
  ) {
    setLastSeen({ shareToken: token, grantToken, videoData, comments });
  }

  useEffect(() => {
    requestRef.current = null;
    setIsRequesting(false);
    setAccessGrant(null);
    setHasAttemptedAutoGrant(false);
    setGrantError(null);
    setPasswordError(false);
  }, [token]);

  const acquireGrant = useCallback(
    (password?: string): Promise<string | null> => {
      if (requestRef.current?.shareToken === token) return requestRef.current.answer;

      const requestId = ++requestIdRef.current;
      const isCurrent = () => requestRef.current?.requestId === requestId;
      const fail = () => {
        if (password) setPasswordError(true);
        else setGrantError(OPEN_FAILED_MESSAGE);
        return null;
      };
      setIsRequesting(true);
      setGrantError(null);
      setPasswordError(false);

      const answer = issueAccessGrant({ token, password })
        .then(
          (result) => {
            if (!isCurrent()) return null;
            if (!result.ok || !result.grantToken) return fail();
            setAccessGrant({ shareToken: token, grantToken: result.grantToken });
            return result.grantToken;
          },
          () => (isCurrent() ? fail() : null),
        )
        .finally(() => {
          if (!isCurrent()) return;
          requestRef.current = null;
          setIsRequesting(false);
        });
      requestRef.current = { shareToken: token, requestId, answer };
      return answer;
    },
    [issueAccessGrant, token],
  );

  const opensByItself = shareInfo?.status === "ok";
  // A grant that never showed the video isn't replaced: a new one wouldn't either.
  const hasEnded = grantToken !== null && videoData === null && lastSeen?.grantToken === grantToken;

  useEffect(() => {
    if (!opensByItself) return;
    if (!grantToken && !hasAttemptedAutoGrant) {
      setHasAttemptedAutoGrant(true);
      void acquireGrant();
    } else if (hasEnded && !grantError) {
      void acquireGrant();
    }
  }, [acquireGrant, grantError, grantToken, hasAttemptedAutoGrant, hasEnded, opensByItself]);

  /** The grant for a request to the server: one that has run out is replaced first. */
  const getWorkingGrant = async () => {
    // Nothing tells an open page that time ran out, so look at the clock.
    const hasRunOut = hasEnded || (videoData ? videoData.grantExpiresAt <= Date.now() : false);
    if (!hasRunOut) return grantToken;
    return opensByItself ? await acquireGrant() : null;
  };

  const isReplacing =
    lastSeen?.shareToken === token &&
    grantToken !== null &&
    !grantError &&
    opensByItself &&
    (hasEnded || videoData === undefined);
  const shown = isReplacing ? lastSeen : { videoData, comments };

  return {
    shareInfo,
    videoData: shown.videoData,
    comments: shown.comments,
    /** Null while there is no access; an ended grant counts as none. */
    grantToken: hasEnded && !isReplacing ? null : grantToken,
    isOpening: opensByItself && !grantToken && (!hasAttemptedAutoGrant || isRequesting),
    isRequesting,
    grantError,
    passwordError,
    acquireGrant,
    getWorkingGrant,
  };
}
