import { useState } from "react";
import { useQuery } from "convex/react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { DrawingLayer } from "@/components/drawing/DrawingLayer";
import { DrawingTools } from "@/components/drawing/DrawingTools";
import type { useSketch } from "@/components/drawing/useSketch";

/** The storyboard picture a note was drawn on, with the drawing. */
export function NoteDrawing({
  drawingId,
  reviewToken,
}: {
  drawingId: string;
  reviewToken?: string;
}) {
  const drawing = useQuery(api.drawings.get, {
    drawingId: drawingId as Id<"drawings">,
    reviewToken,
  });
  const [aspect, setAspect] = useState<number | null>(null);
  if (!drawing?.pictureUrl) return null;
  return (
    <div className="relative mt-2 w-full max-w-md">
      <img
        src={drawing.pictureUrl}
        alt=""
        className="block w-full"
        onLoad={({ currentTarget: image }) => setAspect(image.naturalWidth / image.naturalHeight)}
      />
      {aspect && <DrawingLayer aspect={aspect} strokes={drawing.strokes} />}
    </div>
  );
}

/** In the composer: the scene's picture to draw on. */
export function NoteSketch({
  pictureUrl,
  sketch,
}: {
  pictureUrl: string;
  sketch: ReturnType<typeof useSketch>;
}) {
  const [aspect, setAspect] = useState<number | null>(null);
  return (
    <div className="max-w-2xl border-2 border-(--border)!">
      <div className="bg-(--background) px-2 py-1">
        <DrawingTools {...sketch.tools} />
      </div>
      <div className="relative">
        <img
          src={pictureUrl}
          alt=""
          draggable={false}
          className="block w-full"
          onLoad={({ currentTarget: image }) => setAspect(image.naturalWidth / image.naturalHeight)}
        />
        {aspect && <DrawingLayer aspect={aspect} {...sketch.layer} />}
      </div>
    </div>
  );
}
