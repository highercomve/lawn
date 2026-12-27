// Reads what `convex run migrations:status` prints. Exits with 0 when every
// migration is done, 2 when one failed (and says why), 3 while they are running.
import { readFileSync } from "node:fs";

const statuses = JSON.parse(readFileSync(0, "utf8"));
const failed = statuses.filter((status) => status.state === "failed");
for (const { name, error } of failed)
  console.error(`${name} failed: ${error ?? "no reason given"}`);
process.exit(failed.length > 0 ? 2 : statuses.every(({ state }) => state === "success") ? 0 : 3);
