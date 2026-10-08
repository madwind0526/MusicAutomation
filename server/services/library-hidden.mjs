import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import path from "node:path";

/**
 * The songs the user cleared from the library list. Only the list forgets them: their files stay where they are,
 * and "show again" brings them back. The song number is the key, like the upload registry, so a song keeps being
 * hidden when it moves to the archive folder.
 */
export function createHiddenList(filePath) {
  let chain = Promise.resolve();

  async function read() {
    try {
      const parsed = JSON.parse(await readFile(filePath, "utf8"));
      return new Set(Array.isArray(parsed) ? parsed.filter((item) => typeof item === "string") : []);
    } catch {
      return new Set();
    }
  }

  // Writes are queued one after another so two requests cannot lose each other's change.
  function write(change) {
    chain = chain.then(async () => {
      const next = change(await read());
      await mkdir(path.dirname(filePath), { recursive: true });
      const temporaryPath = `${filePath}.${process.pid}.tmp`;
      await writeFile(temporaryPath, JSON.stringify([...next].sort(), null, 2), "utf8");
      await rename(temporaryPath, filePath);
    });
    return chain;
  }

  return {
    all: read,
    add: (stems) => write((set) => new Set([...set, ...stems.filter((stem) => typeof stem === "string" && stem)])),
    clear: () => write(() => new Set()),
    /** Forgets the marks of songs that no longer exist. */
    remove: (stems) => write((set) => new Set([...set].filter((stem) => !stems.includes(stem)))),
  };
}
