import { useEffect, type RefObject } from "react";
import { loadHlsRuntime } from "@/lib/muxPlayback";

/** Loads a stream or a file into a plain video element. */
export function useHlsVideo(
  videoRef: RefObject<HTMLVideoElement | null>,
  src: string | undefined,
  onError: () => void,
) {
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !src) return;
    let stopped = false;
    let detach = () => {};
    const attach = async () => {
      const runtime = src.includes(".m3u8") ? await loadHlsRuntime() : null;
      if (stopped) return;
      if (!runtime?.default.isSupported()) {
        video.src = src;
        return;
      }
      const hls = new runtime.default({ enableWorker: true });
      detach = () => hls.destroy();
      hls.on(runtime.default.Events.ERROR, (_event, data) => {
        if (data.fatal) onError();
      });
      hls.loadSource(src);
      hls.attachMedia(video);
    };
    video.addEventListener("error", onError);
    attach().catch(onError);
    return () => {
      stopped = true;
      video.removeEventListener("error", onError);
      detach();
      video.removeAttribute("src");
      video.load();
    };
  }, [onError, src, videoRef]);
}
