import { useAction } from "convex/react";
import { useEffect, useRef, useState } from "react";
import { Download, Loader2 } from "lucide-react";
import { api } from "@convex/_generated/api";
import type { Id } from "@convex/_generated/dataModel";
import { assetType } from "@convex/assetTypes";
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { loadHlsRuntime } from "@/lib/muxPlayback";

type Asset = { id: Id<"projectAssets">; filename: string };

// How often to ask whether a preview copy is ready, and the most text shown.
const PREVIEW_POLL_MS = 8_000;
const TEXT_PREVIEW_BYTES = 64 * 1024;

/**
 * Shows a project asset in place: the original file when the browser can play
 * or show it, else (for videos) a preview copy made on demand.
 */
export function AssetPreviewDialog({
  asset,
  onClose,
  onDownload,
}: {
  asset: Asset | null;
  onClose: () => void;
  onDownload: (asset: Asset) => void;
}) {
  return (
    <Dialog open={asset !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="max-h-[92vh] max-w-5xl grid-rows-[auto_minmax(0,1fr)_auto] overflow-hidden p-0">
        {asset && (
          <>
            <div className="border-b-2 border-[#1a1a1a] px-5 py-4 pr-12">
              <DialogTitle className="truncate normal-case" title={asset.filename}>
                {asset.filename}
              </DialogTitle>
              <DialogDescription className="sr-only">Preview of {asset.filename}</DialogDescription>
            </div>
            <div className="min-h-0 overflow-auto bg-(--surface-alt)">
              <Preview key={asset.id} asset={asset} />
            </div>
            <div className="flex justify-end border-t-2 border-[#1a1a1a] px-5 py-3">
              <Button type="button" variant="outline" onClick={() => onDownload(asset)}>
                <Download className="mr-2 h-4 w-4" aria-hidden="true" />
                Download
              </Button>
            </div>
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}

function Preview({ asset }: { asset: Asset }) {
  const previewUrl = useAction(api.projectAssetActions.previewUrl);
  const [url, setUrl] = useState<string | null>(null);
  const [error, setError] = useState("");
  const { kind } = assetType(asset.filename);

  useEffect(() => {
    let cancelled = false;
    if (kind === "other") return;
    previewUrl({ assetId: asset.id })
      .then((result) => !cancelled && setUrl(result.url))
      .catch(() => !cancelled && setError("The file couldn't be opened. Try downloading it."));
    return () => {
      cancelled = true;
    };
  }, [asset.id, kind, previewUrl]);

  if (kind === "other") return <Message>There's no preview for this kind of file.</Message>;
  if (error) return <Message>{error}</Message>;
  if (!url) return <Waiting>Opening…</Waiting>;

  switch (kind) {
    case "video":
      return <VideoPreview asset={asset} originalUrl={url} />;
    case "audio":
      return <AudioPreview url={url} />;
    case "image":
      return <ImagePreview url={url} name={asset.filename} />;
    case "pdf":
      return <iframe title={asset.filename} src={url} className="h-[75vh] w-full bg-white" />;
    case "text":
      return <TextPreview url={url} />;
  }
}

function Message({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-64 items-center justify-center p-8 text-center font-mono text-sm text-[#888]">
      <p>{children}</p>
    </div>
  );
}

function Waiting({ children }: { children: React.ReactNode }) {
  return (
    <div className="flex min-h-64 flex-col items-center justify-center gap-3 p-8 text-center font-mono text-sm text-[#888]">
      <Loader2 className="h-6 w-6 animate-spin" aria-hidden="true" />
      <p>{children}</p>
    </div>
  );
}

/**
 * Plays the original. When the browser can't (an unsupported codec, or only
 * the sound decodes), asks for a preview copy: made once, on the first such
 * request, then reused by everyone.
 */
function VideoPreview({ asset, originalUrl }: { asset: Asset; originalUrl: string }) {
  const requestPreview = useAction(api.projectAssetActions.requestPreview);
  const [phase, setPhase] = useState<"original" | "preparing" | "converted" | "failed">("original");
  const [failure, setFailure] = useState("");
  const [hlsUrl, setHlsUrl] = useState<string | null>(null);

  useEffect(() => {
    if (phase !== "preparing") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      try {
        const result = await requestPreview({ assetId: asset.id });
        if (cancelled) return;
        if (result.status === "ready") {
          setHlsUrl(result.url);
          setPhase("converted");
        } else if (result.status === "failed") {
          setFailure("A preview couldn't be made for this file. Download it to watch it.");
          setPhase("failed");
        } else {
          timer = setTimeout(ask, PREVIEW_POLL_MS);
        }
      } catch (error) {
        if (cancelled) return;
        const message = error instanceof Error ? error.message : "";
        setFailure(
          /subscription|couldn't be made|isn't|aren't/i.test(message)
            ? message.replace(/^.*Uncaught ConvexError: /, "").split("\n")[0]
            : "A preview couldn't be made right now. Try again later, or download the file.",
        );
        setPhase("failed");
      }
    };
    void ask();
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [phase, asset.id, requestPreview]);

  if (phase === "original") {
    return (
      <video
        src={originalUrl}
        controls
        autoPlay
        playsInline
        className="max-h-[75vh] w-full bg-black"
        onError={() => setPhase("preparing")}
        onLoadedMetadata={(event) => {
          // Only the sound decoded: the browser can't show this video's picture.
          if (event.currentTarget.videoWidth === 0) setPhase("preparing");
        }}
      />
    );
  }
  if (phase === "preparing") {
    return (
      <Waiting>
        This browser can't play this file as it is, so cutroom is making a preview copy. It usually
        takes a minute or two; you can leave and come back.
      </Waiting>
    );
  }
  if (phase === "failed" || !hlsUrl) return <Message>{failure}</Message>;
  return <HlsVideo url={hlsUrl} />;
}

function HlsVideo({ url }: { url: string }) {
  const ref = useRef<HTMLVideoElement>(null);
  const [error, setError] = useState(false);

  useEffect(() => {
    const video = ref.current;
    if (!video) return;
    // hls.js wherever it works (as the review player does): Chrome now also
    // claims native HLS, which doesn't play these playlists. Safari and iOS
    // without Media Source play HLS themselves.
    let destroyed = false;
    let hls: import("hls.js").default | null = null;
    loadHlsRuntime()
      ?.then(({ default: Hls }) => {
        if (destroyed) return;
        if (!Hls.isSupported()) {
          if (video.canPlayType("application/vnd.apple.mpegurl")) video.src = url;
          else setError(true);
          return;
        }
        hls = new Hls({ enableWorker: true });
        hls.on(Hls.Events.ERROR, (_event, data) => data.fatal && setError(true));
        hls.loadSource(url);
        hls.attachMedia(video);
      })
      .catch(() => setError(true));
    return () => {
      destroyed = true;
      hls?.destroy();
    };
  }, [url]);

  if (error) return <Message>The preview couldn't be played. Try downloading the file.</Message>;
  return <video ref={ref} controls autoPlay playsInline className="max-h-[75vh] w-full bg-black" />;
}

function AudioPreview({ url }: { url: string }) {
  const [error, setError] = useState(false);
  if (error)
    return <Message>This browser can't play this audio file. Download it to listen.</Message>;
  return (
    <div className="flex min-h-48 items-center justify-center p-8">
      <audio
        src={url}
        controls
        autoPlay
        className="w-full max-w-xl"
        onError={() => setError(true)}
      />
    </div>
  );
}

function ImagePreview({ url, name }: { url: string; name: string }) {
  const [error, setError] = useState(false);
  if (error) return <Message>This browser can't show this image. Download it to see it.</Message>;
  return (
    <div className="flex items-center justify-center p-4">
      <img
        src={url}
        alt={name}
        className="max-h-[75vh] max-w-full object-contain"
        onError={() => setError(true)}
      />
    </div>
  );
}

function TextPreview({ url }: { url: string }) {
  const [text, setText] = useState<string | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [error, setError] = useState(false);

  useEffect(() => {
    let cancelled = false;
    // One byte more than is shown: if it arrives, the file goes on. (The
    // bucket doesn't expose Content-Range to scripts, so it can't tell us.)
    fetch(url, { headers: { Range: `bytes=0-${TEXT_PREVIEW_BYTES}` } })
      .then(async (response) => {
        if (!response.ok) throw new Error(String(response.status));
        const bytes = new Uint8Array(await response.arrayBuffer());
        if (cancelled) return;
        setTruncated(bytes.length > TEXT_PREVIEW_BYTES);
        setText(new TextDecoder().decode(bytes.subarray(0, TEXT_PREVIEW_BYTES)));
      })
      .catch(() => !cancelled && setError(true));
    return () => {
      cancelled = true;
    };
  }, [url]);

  if (error) return <Message>The file couldn't be read. Try downloading it.</Message>;
  if (text === null) return <Waiting>Opening…</Waiting>;
  return (
    <div className="p-5">
      <pre className="font-mono text-sm leading-relaxed break-words whitespace-pre-wrap">
        {text}
      </pre>
      {truncated && (
        <p className="mt-4 font-mono text-xs text-[#888]">
          Showing the start of the file. Download it to see the rest.
        </p>
      )}
    </div>
  );
}
