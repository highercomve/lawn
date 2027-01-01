import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { fitPicture } from "@/lib/drawing";

/** A layer exactly as large as the video's picture, without the black bars. */
export function PictureOverlay({
  videoRef,
  render,
}: {
  videoRef: RefObject<HTMLVideoElement | null>;
  render: (aspect: number) => ReactNode;
}) {
  const [box, setBox] = useState<ReturnType<typeof fitPicture>>(null);
  useEffect(() => {
    const video = videoRef.current;
    if (!video) return;
    const measure = () =>
      setBox(
        fitPicture(
          { width: video.clientWidth, height: video.clientHeight },
          { width: video.videoWidth, height: video.videoHeight },
        ),
      );
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(video);
    video.addEventListener("resize", measure);
    return () => {
      observer.disconnect();
      video.removeEventListener("resize", measure);
    };
  }, [videoRef]);
  if (!box) return null;
  return (
    <div className="absolute z-[15]" style={box}>
      {render(box.width / box.height)}
    </div>
  );
}
