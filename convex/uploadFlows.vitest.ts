// @vitest-environment node
/// <reference types="vite/client" />

import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CreateBucketCommand, PutObjectCommand } from "@aws-sdk/client-s3";
import { convexTest } from "convex-test";
import { expect, test, vi } from "vitest";
import { api, internal } from "./_generated/api";
import schema from "./schema";

const modules = import.meta.glob("./**/*.ts");
const endpoint = process.env.CUTROOM_TEST_S3_ENDPOINT;

test.skipIf(!endpoint)(
  "review uploads reach both processors and raw assets round-trip unchanged",
  async () => {
    const directory = mkdtempSync(join(tmpdir(), "cutroom-upload-"));
    const originalFetch = globalThis.fetch;
    const bucket = "cutroom-test-" + crypto.randomUUID();
    const settings = {
      S3_ENDPOINT: endpoint,
      S3_BUCKET_NAME: bucket,
      S3_REGION: "us-east-1",
      S3_ACCESS_KEY_ID: "local-test",
      S3_SECRET_ACCESS_KEY: "local-test-secret",
      CONVEX_SITE_URL: "https://cutroom.example.test",
      REVIEW_MEDIA_SIGNING_KEY: "local-test-playback-key",
      COCONUT_API_KEY: "local-test",
      COCONUT_B2_BUCKET_ID: "local-test",
      COCONUT_B2_KEY_ID: "local-test",
      COCONUT_B2_APPLICATION_KEY: "local-test",
      CHUNKIFY_PROJECT_ACCESS_TOKEN: "local-test",
      CHUNKIFY_STORAGE_ID: "local-test",
    };
    for (const [name, value] of Object.entries(settings)) vi.stubEnv(name, value);

    try {
      const source = join(directory, "edit.mp4");
      execFileSync("ffmpeg", [
        "-hide_banner",
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "testsrc2=s=160x90:r=24",
        "-t",
        "1",
        "-c:v",
        "libx264",
        "-pix_fmt",
        "yuv420p",
        source,
      ]);
      execFileSync("ffmpeg", [
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        source,
        "-c",
        "copy",
        "-f",
        "hls",
        "-hls_segment_filename",
        join(directory, "segment%d.ts"),
        join(directory, "stream.m3u8"),
      ]);
      execFileSync("ffmpeg", [
        "-hide_banner",
        "-loglevel",
        "error",
        "-i",
        source,
        "-frames:v",
        "1",
        join(directory, "poster.jpg"),
      ]);
      const video = readFileSync(source);
      const segment = readFileSync(join(directory, "segment0.ts"));
      const poster = readFileSync(join(directory, "poster.jpg"));
      const { getS3Client } = await import("./s3");
      const s3 = getS3Client();
      await s3.send(new CreateBucketCommand({ Bucket: bucket }));
      const put = async (key: string, body: Buffer | string) => {
        await s3.send(new PutObjectCommand({ Bucket: bucket, Key: key, Body: body }));
      };

      const t = convexTest(schema, modules);
      const projectId = await t.run(async (ctx) => {
        const teamId = await ctx.db.insert("teams", {
          name: "Smoke test",
          slug: "smoke-test",
          ownerClerkId: "editor",
          plan: "basic",
          compPlan: "basic",
        });
        await ctx.db.insert("teamMembers", {
          teamId,
          userClerkId: "editor",
          userEmail: "editor@example.test",
          userName: "Editor",
          role: "admin",
        });
        return ctx.db.insert("projects", { teamId, name: "Test uploads" });
      });
      const editor = t.withIdentity({ subject: "editor" });
      let providerRequests = 0;
      let outputPrefix = "";
      async function verifyOriginal(url: string) {
        const response = await originalFetch(url);
        expect(response.status).toBe(200);
        expect(Buffer.from(await response.arrayBuffer())).toEqual(video);
      }
      vi.stubGlobal("fetch", (async (input, init) => {
        const url = new URL(input instanceof Request ? input.url : String(input));
        if (!["api.coconut.co", "api.chunkify.dev"].includes(url.hostname))
          return originalFetch(input, init);
        providerRequests++;
        const body = init?.body ? JSON.parse(String(init.body)) : null;
        switch (url.pathname) {
          case "/v2/jobs":
            await verifyOriginal(body.input.url);
            outputPrefix = body.outputs.httpstream.hls.path.slice(1, -3);
            return Response.json({ id: "coconut-job" });
          case "/v2/jobs/coconut-job":
            return Response.json({ status: "job.completed" });
          case "/v1/sources":
            await verifyOriginal(body.url);
            return Response.json({ data: { id: "chunkify-source" } });
          case "/v1/assets":
            outputPrefix = body.path_template + "/";
            return Response.json({ data: { id: "chunkify-asset" } });
          case "/v1/assets/chunkify-asset":
            return Response.json({
              data: {
                status: "ready",
                playback_path: outputPrefix + "manifest.m3u8",
                poster: { path: outputPrefix + "poster.jpg" },
              },
            });
          default:
            throw new Error("Unexpected transcoder request " + url.pathname);
        }
      }) as typeof fetch);

      for (const provider of ["coconut", "chunkify"]) {
        vi.stubEnv("VIDEO_PROCESSOR", provider);
        const videoId = await editor.mutation(api.videos.create, {
          projectId,
          title: provider + " review",
          fileSize: video.length,
          contentType: "video/mp4",
        });
        const upload = await editor.action(api.videoActions.initiateVideoUpload, {
          videoId,
          filename: "edit.mp4",
          fileSize: video.length,
          contentType: "video/mp4",
        });
        if (upload.strategy !== "single") throw new Error("Expected a single-part test upload");
        expect(
          (
            await fetch(upload.url, {
              method: "PUT",
              headers: { "Content-Type": "video/mp4" },
              body: new Uint8Array(video),
            })
          ).ok,
        ).toBe(true);
        await editor.action(api.videoActions.markUploadComplete, { videoId });
        const pending = await editor.query(api.videos.getVideoForPlayback, { videoId });
        expect(pending).toMatchObject({ status: "processing", externalProcessing: { provider } });
        const attempt = pending?.externalProcessing?.attempt;
        expect(attempt).toBeTruthy();
        if (!attempt) throw new Error("Review attempt was not saved");

        const playlist =
          outputPrefix + (provider === "coconut" ? "hls/master.m3u8" : "playback.m3u8");
        const playlistFolder = playlist.slice(0, playlist.lastIndexOf("/") + 1);
        if (provider === "chunkify") {
          // Chunkify's manifest points at its own CDN; Cutroom must not serve it.
          await put(
            outputPrefix + "manifest.m3u8",
            "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=240000\nhttps://stream.chunkify.dev/x/index.m3u8\n",
          );
        }
        await Promise.all([
          put(playlist, "#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=240000\nstream.m3u8\n"),
          put(playlistFolder + "stream.m3u8", readFileSync(join(directory, "stream.m3u8"))),
          put(playlistFolder + "segment0.ts", segment),
          put(outputPrefix + "poster.jpg", poster),
        ]);
        await t.action(internal.videoActions.pollExternalJob, { videoId, attempt, remaining: 1 });
        expect(await editor.query(api.videos.getVideoForPlayback, { videoId })).toMatchObject({
          status: "ready",
        });
        const session = await editor.action(api.videoActions.getPlaybackSession, { videoId });
        const manifest = await t.fetch(new URL(session.url).pathname);
        expect(manifest.status).toBe(200);
        const streamUrl = (await manifest.text())
          .split("\n")
          .find((line) => line.startsWith("https://"));
        expect(streamUrl).toBeTruthy();
        const stream = await t.fetch(new URL(streamUrl!).pathname);
        expect(stream.status).toBe(200);
        const mediaUrl = (await stream.text())
          .split("\n")
          .find((line) => line.startsWith(endpoint!));
        expect(mediaUrl).toBeTruthy();
        const media = await fetch(mediaUrl!);
        expect(media.status).toBe(200);
        const deliveredSegment = Buffer.from(await media.arrayBuffer());
        expect(deliveredSegment).toEqual(segment);
        execFileSync(
          "ffmpeg",
          [
            "-hide_banner",
            "-loglevel",
            "error",
            "-xerror",
            "-f",
            "mpegts",
            "-i",
            "pipe:0",
            "-f",
            "null",
            "-",
          ],
          { input: deliveredSegment },
        );
        const posterResponse = await t.fetch(new URL(session.posterUrl).pathname);
        expect(posterResponse.status).toBe(307);
        expect(
          Buffer.from(await (await fetch(posterResponse.headers.get("location")!)).arrayBuffer()),
        ).toEqual(poster);
      }
      expect(providerRequests).toBe(5);

      const files = [
        { filename: "raw-footage.mp4", bytes: video },
        { filename: "shot notes.txt", bytes: Buffer.from("Keep the original files unchanged.\n") },
      ];
      for (const { filename, bytes } of files) {
        const upload = await editor.action(api.projectAssetActions.begin, {
          projectId,
          filename,
          size: bytes.length,
        });
        expect((await fetch(upload.url, { method: "PUT", body: new Uint8Array(bytes) })).ok).toBe(
          true,
        );
        await editor.action(api.projectAssetActions.finish, { assetId: upload.assetId });
        // Reusing the staging URL must not change the file already published.
        expect(
          (await fetch(upload.url, { method: "PUT", body: new Uint8Array(bytes.length) })).ok,
        ).toBe(true);
        const download = await editor.action(api.projectAssetActions.download, {
          assetId: upload.assetId,
        });
        expect(download.filename).toBe(filename);
        const response = await fetch(download.url);
        expect(response.status).toBe(200);
        expect(response.headers.get("content-disposition")).toContain("attachment");
        expect(Buffer.from(await response.arrayBuffer())).toEqual(bytes);
      }
      expect(providerRequests).toBe(5);
      const assets = await editor.query(api.projectAssets.list, {
        projectId,
        paginationOpts: { cursor: null, numItems: 10 },
      });
      expect(assets.page.map(({ filename }) => filename).sort()).toEqual(
        files.map(({ filename }) => filename).sort(),
      );
      expect(await t.run((ctx) => ctx.db.query("videos").collect())).toHaveLength(2);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    }
  },
  30_000,
);
