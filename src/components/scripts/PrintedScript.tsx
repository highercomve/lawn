import { useEffect, useRef } from "react";
import { createPortal } from "react-dom";
import { sceneSeconds, scriptSize, type Scene } from "@/lib/scriptScenes";

/**
 * The script laid out on paper, and the browser's print dialog, which also saves
 * as PDF. Waits for the pictures; only this is printed (see .print-sheet in app.css).
 */
export function PrintedScript({
  title,
  note,
  scenes,
  frames,
  onDone,
}: {
  title: string;
  note: string;
  scenes: readonly Scene[];
  frames: Record<string, string>;
  onDone: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const doneRef = useRef(onDone);
  doneRef.current = onDone;
  const hasPictures = scenes.some(({ frameId }) => frameId);

  useEffect(() => {
    let cancelled = false;
    const oldTitle = document.title;
    const finish = () => {
      document.title = oldTitle;
      doneRef.current();
    };
    const print = async () => {
      const pictures = [...(ref.current?.querySelectorAll("img") ?? [])];
      // A picture that doesn't load leaves a gap; it mustn't stop the rest.
      await Promise.all(pictures.map((picture) => picture.decode().catch(() => undefined)));
      if (cancelled) return;
      document.title = title; // The name offered for the PDF.
      // Some browsers return from print() before they have printed.
      window.addEventListener("afterprint", finish, { once: true });
      window.print();
    };
    void print();
    return () => {
      cancelled = true;
      window.removeEventListener("afterprint", finish);
      document.title = oldTitle;
    };
  }, [title]);

  return createPortal(
    <div ref={ref} className="print-sheet" aria-hidden="true">
      <header>
        <h1>{title}</h1>
        <p>
          {note} {scriptSize(scenes)}.
        </p>
      </header>
      <ol className={hasPictures ? "with-pictures" : undefined}>
        {scenes.map((scene, index) => {
          const url = scene.frameId ? frames[scene.frameId] : undefined;
          return (
            <li key={scene.id}>
              {hasPictures && <div className="picture">{url && <img src={url} alt="" />}</div>}
              <p className="number">
                {index + 1} <span>{sceneSeconds(scene)} s</span>
              </p>
              {scene.picture && (
                <p>
                  <b>We see</b> {scene.picture}
                </p>
              )}
              {scene.sound && (
                <p>
                  <b>We hear</b> {scene.sound}
                </p>
              )}
            </li>
          );
        })}
      </ol>
    </div>,
    document.body,
  );
}
