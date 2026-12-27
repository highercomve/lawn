import { useCallback, useEffect, useRef, useState, type RefCallback } from "react";
import type { Id } from "@convex/_generated/dataModel";

const PROJECT_PRESENCE_VIDEO_LIMIT = 40;
const PROJECT_PRESENCE_ROOT_MARGIN_PX = 480;

type ProjectPresenceCandidate = {
  videoId: Id<"videos">;
  top: number;
  bottom: number;
};

type ProjectPresenceSelection = {
  scopeKey?: string;
  videoIds: Id<"videos">[];
};

function sameVideoIds(left: readonly Id<"videos">[], right: readonly Id<"videos">[]) {
  return left.length === right.length && left.every((videoId, index) => videoId === right[index]);
}

export function selectProjectPresenceVideoIds(
  candidates: readonly ProjectPresenceCandidate[],
  viewport: { top: number; bottom: number },
  limit = PROJECT_PRESENCE_VIDEO_LIMIT,
) {
  const nearestByVideoId = new Map<Id<"videos">, ProjectPresenceCandidate & { distance: number }>();

  for (const candidate of candidates) {
    if (!Number.isFinite(candidate.top) || !Number.isFinite(candidate.bottom)) continue;

    const distance =
      candidate.bottom < viewport.top
        ? viewport.top - candidate.bottom
        : candidate.top > viewport.bottom
          ? candidate.top - viewport.bottom
          : 0;
    const previous = nearestByVideoId.get(candidate.videoId);
    if (
      !previous ||
      distance < previous.distance ||
      (distance === previous.distance && candidate.top < previous.top)
    ) {
      nearestByVideoId.set(candidate.videoId, { ...candidate, distance });
    }
  }

  const selected = [...nearestByVideoId.values()]
    .sort(
      (left, right) =>
        left.distance - right.distance ||
        left.top - right.top ||
        String(left.videoId).localeCompare(String(right.videoId)),
    )
    .slice(0, Math.max(0, Math.floor(limit)))
    .map(({ videoId }) => videoId);

  // Convex query arguments are value-sensitive. Keep the same selected set in
  // a canonical order so layout-only changes do not restart the subscription.
  return selected.sort((left, right) => String(left).localeCompare(String(right)));
}

export function useProjectPresenceViewport(
  scopeKey: string | undefined,
  trackedVideoIds: readonly Id<"videos">[],
  layoutKey: string,
) {
  const [rootElement, setRootElement] = useState<HTMLDivElement | null>(null);
  const [selection, setSelection] = useState<ProjectPresenceSelection>({ videoIds: [] });
  const scopeKeyRef = useRef(scopeKey);
  const nodesByVideoIdRef = useRef(new Map<Id<"videos">, HTMLDivElement>());
  const videoIdsByNodeRef = useRef(new WeakMap<Element, Id<"videos">>());
  const nearbyVideoIdsRef = useRef(new Set<Id<"videos">>());
  const observerRef = useRef<IntersectionObserver | null>(null);
  const animationFrameRef = useRef<number | null>(null);
  const recomputeSelectionRef = useRef<() => void>(() => {});
  const refCallbacksByVideoIdRef = useRef(new Map<Id<"videos">, RefCallback<HTMLDivElement>>());

  const recomputeSelection = useCallback(() => {
    const currentScopeKey = scopeKeyRef.current;
    const root = rootElement;
    let videoIds: Id<"videos">[] = [];

    if (currentScopeKey && root) {
      const rootBounds = root.getBoundingClientRect();
      const candidates = [...nearbyVideoIdsRef.current].flatMap((videoId) => {
        const node = nodesByVideoIdRef.current.get(videoId);
        if (!node?.isConnected) return [];
        const bounds = node.getBoundingClientRect();
        return [{ videoId, top: bounds.top, bottom: bounds.bottom }];
      });
      videoIds = selectProjectPresenceVideoIds(candidates, rootBounds);
    }

    setSelection((current) =>
      current.scopeKey === currentScopeKey && sameVideoIds(current.videoIds, videoIds)
        ? current
        : { scopeKey: currentScopeKey, videoIds },
    );
  }, [rootElement]);

  const scheduleSelection = useCallback(() => {
    if (typeof window === "undefined" || animationFrameRef.current !== null) return;
    animationFrameRef.current = window.requestAnimationFrame(() => {
      animationFrameRef.current = null;
      recomputeSelectionRef.current();
    });
  }, []);

  useEffect(() => {
    scopeKeyRef.current = scopeKey;
    recomputeSelectionRef.current = recomputeSelection;
    scheduleSelection();
  }, [recomputeSelection, scheduleSelection, scopeKey]);

  useEffect(() => {
    const nearbyVideoIds = nearbyVideoIdsRef.current;
    nearbyVideoIds.clear();

    if (!rootElement || !scopeKey || typeof IntersectionObserver === "undefined") {
      scheduleSelection();
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const videoId = videoIdsByNodeRef.current.get(entry.target);
          if (!videoId || nodesByVideoIdRef.current.get(videoId) !== entry.target) continue;

          if (entry.isIntersecting) {
            nearbyVideoIds.add(videoId);
          } else {
            nearbyVideoIds.delete(videoId);
          }
        }
        scheduleSelection();
      },
      {
        root: rootElement,
        rootMargin: `${PROJECT_PRESENCE_ROOT_MARGIN_PX}px 0px`,
      },
    );
    observerRef.current = observer;

    for (const node of nodesByVideoIdRef.current.values()) {
      observer.observe(node);
    }

    const handleViewportChange = () => scheduleSelection();
    rootElement.addEventListener("scroll", handleViewportChange, { passive: true });
    window.addEventListener("resize", handleViewportChange);

    return () => {
      rootElement.removeEventListener("scroll", handleViewportChange);
      window.removeEventListener("resize", handleViewportChange);
      observer.disconnect();
      if (observerRef.current === observer) observerRef.current = null;
      nearbyVideoIds.clear();
    };
  }, [rootElement, scheduleSelection, scopeKey]);

  useEffect(() => {
    const tracked = new Set(trackedVideoIds);

    for (const [videoId, node] of nodesByVideoIdRef.current) {
      if (tracked.has(videoId)) continue;
      observerRef.current?.unobserve(node);
      nodesByVideoIdRef.current.delete(videoId);
      nearbyVideoIdsRef.current.delete(videoId);
    }
    for (const videoId of refCallbacksByVideoIdRef.current.keys()) {
      if (!tracked.has(videoId)) {
        refCallbacksByVideoIdRef.current.delete(videoId);
      }
    }

    scheduleSelection();
  }, [scheduleSelection, trackedVideoIds]);

  useEffect(() => {
    scheduleSelection();
  }, [layoutKey, scheduleSelection]);

  useEffect(
    () => () => {
      if (animationFrameRef.current !== null) {
        window.cancelAnimationFrame(animationFrameRef.current);
      }
      observerRef.current?.disconnect();
      nodesByVideoIdRef.current.clear();
      nearbyVideoIdsRef.current.clear();
      refCallbacksByVideoIdRef.current.clear();
    },
    [],
  );

  const getVideoPresenceRef = useCallback(
    (videoId: Id<"videos">) => {
      const existingCallback = refCallbacksByVideoIdRef.current.get(videoId);
      if (existingCallback) return existingCallback;

      const callback: RefCallback<HTMLDivElement> = (node) => {
        const previousNode = nodesByVideoIdRef.current.get(videoId);
        if (previousNode === node) return;

        if (previousNode) {
          observerRef.current?.unobserve(previousNode);
          videoIdsByNodeRef.current.delete(previousNode);
          nearbyVideoIdsRef.current.delete(videoId);
        }

        if (node) {
          nodesByVideoIdRef.current.set(videoId, node);
          videoIdsByNodeRef.current.set(node, videoId);
          observerRef.current?.observe(node);
        } else {
          nodesByVideoIdRef.current.delete(videoId);
        }
        scheduleSelection();
      };
      refCallbacksByVideoIdRef.current.set(videoId, callback);
      return callback;
    },
    [scheduleSelection],
  );

  return {
    presenceRootRef: setRootElement,
    getVideoPresenceRef,
    presenceVideoIds: selection.scopeKey === scopeKey ? selection.videoIds : [],
  };
}
