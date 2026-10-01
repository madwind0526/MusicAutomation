import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";

const RETRYABLE = new Set(["EPERM", "EBUSY", "EACCES"]);

/**
 * Keeps the job list on disk so a server restart (node --watch restarts on every saved file while
 * developing) does not wipe the queue. Written to a temp file first so a crash mid-write cannot
 * leave a half-written list behind.
 */
export function createJobStore(filePath, { renameImpl = rename, retryDelayMs = 25 } = {}) {
  return {
    load() {
      try {
        const parsed = JSON.parse(readFileSync(filePath, "utf8"));
        return Array.isArray(parsed?.jobs) ? parsed.jobs : [];
      } catch (error) {
        if (error?.code !== "ENOENT") console.warn(`[job-store] 작업 목록을 읽지 못해 비워 둡니다: ${error.message}`);
        return [];
      }
    },
    async save(jobs) {
      await mkdir(path.dirname(filePath), { recursive: true });
      const temporaryPath = `${filePath}.${process.pid}.tmp`;
      await writeFile(temporaryPath, JSON.stringify({ version: 1, jobs }, null, 2), "utf8");
      // On Windows an antivirus scan or the indexer can hold the file for a moment, which makes the
      // replacing rename fail once; without a retry that save - and the state it carried - was lost.
      for (let attempt = 1; ; attempt += 1) {
        try {
          await renameImpl(temporaryPath, filePath);
          return;
        } catch (error) {
          if (!RETRYABLE.has(error?.code) || attempt >= 6) throw error;
          await new Promise((resolve) => setTimeout(resolve, retryDelayMs * attempt));
        }
      }
    },
  };
}
