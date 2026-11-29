// After the tests: the run fails when the local API logged an uncaught Worker error while it ran
// (src/apiLog.ts, #255), however the tests themselves did.
import { apiLogPath, uncaughtSinceMark } from "./apiLog";

export default async function globalTeardown() {
  const path = apiLogPath(process.env.DATABASE_URL!);
  const errors = uncaughtSinceMark(path);
  if (errors === null) return console.log(`The API's log at ${path} did not grow during the run (an API this run did not start), so its uncaught errors are not checked.`);
  if (!errors.length) return;
  // One error is often logged with different endings (a stack line run on), so its kind is how it starts.
  const kinds = [...new Map(errors.map((error) => [error.slice(0, 120), error])).values()];
  throw new Error(`The API logged ${errors.length} uncaught error${errors.length === 1 ? "" : "s"} while the tests ran (${path}), ${kinds.length} kind${kinds.length === 1 ? "" : "s"}:\n${kinds.slice(0, 5).join("\n")}`);
}
