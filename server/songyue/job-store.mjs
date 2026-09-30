import { readFileSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Keeps the job list on disk so a server restart (node --watch restarts on every saved file while
 * developing) does not wipe the queue. Written to a temp file first so a crash mid-write cannot
 * leave a half-written list behind.
 */
export function createJobStore(filePath) {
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
      await rename(temporaryPath, filePath);
    },
  };
}
