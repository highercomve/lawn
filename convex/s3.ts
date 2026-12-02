import { S3Client } from "@aws-sdk/client-s3";

// Storage settings come from S3_* environment variables (any S3-compatible
// service: DigitalOcean Spaces, AWS S3, Cloudflare R2, SeaweedFS...). The
// RAILWAY_* names from older deployments still work as a fallback.
function storageEnv(name: string): string | undefined {
  const value = process.env[`S3_${name}`] || process.env[`RAILWAY_${name}`];
  return value && value.trim().length > 0 ? value.trim() : undefined;
}

export const BUCKET_NAME = storageEnv("BUCKET_NAME") || "videos";

function getBasePublicUrl(): string {
  const baseUrl = storageEnv("PUBLIC_URL") || storageEnv("ENDPOINT");
  if (!baseUrl) {
    throw new Error("Missing S3_PUBLIC_URL or S3_ENDPOINT for bucket URLs");
  }
  return baseUrl;
}

export function buildPublicUrl(key: string): string {
  const includeBucket = storageEnv("PUBLIC_URL_INCLUDE_BUCKET") !== "false";
  const url = new URL(getBasePublicUrl());
  const basePath = url.pathname.endsWith("/") ? url.pathname.slice(0, -1) : url.pathname;
  const objectPath = includeBucket ? `${BUCKET_NAME}/${key}` : key;
  url.pathname = `${basePath}/${objectPath}`;
  return url.toString();
}

let _s3Client: S3Client | null = null;

export function getS3Client(): S3Client {
  if (_s3Client) {
    return _s3Client;
  }

  const accessKeyId = storageEnv("ACCESS_KEY_ID");
  const secretAccessKey = storageEnv("SECRET_ACCESS_KEY");

  if (!accessKeyId || !secretAccessKey) {
    throw new Error("Missing S3 credentials (S3_ACCESS_KEY_ID / S3_SECRET_ACCESS_KEY)");
  }

  _s3Client = new S3Client({
    region: storageEnv("REGION") || "us-east-1",
    endpoint: storageEnv("ENDPOINT"),
    credentials: {
      accessKeyId,
      secretAccessKey,
    },
    forcePathStyle: true,
    // Only send checksums when an operation requires them. By default the SDK
    // bakes a CRC32 of the (empty) body into presigned upload URLs, which
    // strict S3-compatible servers (SeaweedFS, MinIO, R2...) reject as BadDigest.
    requestChecksumCalculation: "WHEN_REQUIRED",
    responseChecksumValidation: "WHEN_REQUIRED",
  });
  return _s3Client;
}
