// Prepares the S3-compatible bucket cutroom stores videos in (a DigitalOcean
// Space, an AWS/R2 bucket...): creates it if missing and applies the CORS rules
// browsers need to upload straight to it with presigned URLs.
//
//   bun run s3:setup
//
// Reads S3_ENDPOINT, S3_REGION, S3_BUCKET_NAME, S3_ACCESS_KEY_ID and
// S3_SECRET_ACCESS_KEY (or the older RAILWAY_* names) from the environment;
// bun loads .env.local automatically. Set S3_CORS_ORIGINS to a comma-separated
// list (e.g. https://cutroom.devcrowd.it) to restrict uploads to your app's
// origins; the default from cors-config.json allows any origin.
import {
  CreateBucketCommand,
  GetBucketCorsCommand,
  HeadBucketCommand,
  PutBucketCorsCommand,
  S3Client,
  type CORSRule,
} from "@aws-sdk/client-s3";
import { readFileSync } from "fs";
import { join } from "path";

function storageEnv(name: string): string | undefined {
  const value = process.env[`S3_${name}`] || process.env[`RAILWAY_${name}`];
  return value && value.trim().length > 0 ? value.trim() : undefined;
}

function fail(message: string): never {
  console.error(`s3:setup: ${message}`);
  process.exit(1);
}

const endpoint = storageEnv("ENDPOINT");
const accessKeyId = storageEnv("ACCESS_KEY_ID");
const secretAccessKey = storageEnv("SECRET_ACCESS_KEY");
const region = storageEnv("REGION") || "us-east-1";
const bucket = storageEnv("BUCKET_NAME") || "videos";
if (!endpoint || !accessKeyId || !secretAccessKey) {
  fail("set S3_ENDPOINT, S3_ACCESS_KEY_ID and S3_SECRET_ACCESS_KEY (e.g. in .env.local).");
}

const s3 = new S3Client({
  region,
  endpoint,
  credentials: { accessKeyId, secretAccessKey },
  forcePathStyle: true,
  requestChecksumCalculation: "WHEN_REQUIRED",
  responseChecksumValidation: "WHEN_REQUIRED",
});

const corsFile = JSON.parse(readFileSync(join(process.cwd(), "cors-config.json"), "utf8")) as {
  CORSRules: CORSRule[];
};
const origins = process.env.S3_CORS_ORIGINS?.split(",")
  .map((o) => o.trim())
  .filter(Boolean);
const rules = corsFile.CORSRules.map((rule) =>
  origins?.length ? { ...rule, AllowedOrigins: origins } : rule,
);

console.log(`s3:setup: bucket "${bucket}" at ${endpoint} (region ${region})`);

try {
  await s3.send(new HeadBucketCommand({ Bucket: bucket }));
  console.log("s3:setup: bucket exists");
} catch (error) {
  const status = (error as { $metadata?: { httpStatusCode?: number } }).$metadata?.httpStatusCode;
  if (status === 403) {
    fail("access denied: check the access key, and that it may use this bucket.");
  }
  if (status !== 404) throw error;
  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  console.log("s3:setup: bucket created");
}

await s3.send(
  new PutBucketCorsCommand({ Bucket: bucket, CORSConfiguration: { CORSRules: rules } }),
);
const applied = await s3.send(new GetBucketCorsCommand({ Bucket: bucket }));
const appliedOrigins = applied.CORSRules?.flatMap((r) => r.AllowedOrigins ?? []) ?? [];
console.log(`s3:setup: CORS applied (origins: ${appliedOrigins.join(", ") || "none"})`);
console.log("s3:setup: done");
