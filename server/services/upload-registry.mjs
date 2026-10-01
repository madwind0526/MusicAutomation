import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * Remembers which songs are on YouTube (song number -> video), so the library can show it and never
 * offers to upload the same song twice. Songs moved to the archive folder keep their record because
 * the number is the key, not the folder.
 */
export function createUploadRegistry(filePath) {
  let chain = Promise.resolve();

  async function read() {
    try {
      const parsed = JSON.parse(await readFile(filePath, "utf8"));
      return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : {};
    } catch {
      return {};
    }
  }

  return {
    all: read,
    async get(stem) {
      return (await read())[stem] ?? null;
    },
    // Writes are queued one after another so two uploads finishing together cannot lose each other's record.
    record(stem, info) {
      chain = chain.then(async () => {
        const data = await read();
        data[stem] = info;
        await mkdir(path.dirname(filePath), { recursive: true });
        const temporaryPath = `${filePath}.${process.pid}.tmp`;
        await writeFile(temporaryPath, JSON.stringify(data, null, 2), "utf8");
        await rename(temporaryPath, filePath);
      });
      return chain;
    },
  };
}
