import { copyFile, mkdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";

import { sidecarFileName } from "../songyue/output-path.mjs";
import { readSongIndex, SONG_INDEX_FILE } from "../songyue/sidecar.mjs";

export const AFTER_UPLOAD_ACTIONS = Object.freeze(["keep", "move", "delete"]);

async function exists(filePath) {
  return stat(filePath).then(() => true, () => false);
}

// A second song with the same file name must never overwrite the first one in the archive folder.
async function freeTarget(folder, fileName) {
  const { name, ext } = path.parse(fileName);
  let candidate = path.join(folder, fileName);
  for (let n = 1; await exists(candidate); n += 1) candidate = path.join(folder, `${name}-${n}${ext}`);
  return candidate;
}

// rename cannot cross drives, and the archive is usually on another one.
async function moveFile(from, to) {
  try {
    await rename(from, to);
  } catch (error) {
    if (error?.code !== "EXDEV") throw error;
    await copyFile(from, to);
    await rm(from, { force: true });
  }
}

/**
 * What happens to a song once it is safely on YouTube: nothing, moved to an archive folder or
 * deleted. Moving takes the video together with its lyric and style files and its title, so the
 * archive folder reads as a library of its own. Deleting removes only the video - the small text
 * files stay. This never throws: the upload already succeeded, so a failed move is recorded on the
 * song (localError) instead of turning a published video into a failed upload.
 */
export async function applyAfterUpload(result, { afterUpload = "keep", moveFolder = "", title = "" } = {}) {
  result.localState = "kept";
  if (afterUpload === "keep") return;

  try {
    if (afterUpload === "delete") {
      await rm(result.path, { force: true });
      result.localState = "deleted";
      return;
    }

    if (!moveFolder || !path.isAbsolute(moveFolder)) {
      throw new Error("이동할 폴더가 올바르게 설정되어 있지 않습니다.");
    }
    await mkdir(moveFolder, { recursive: true });

    const sourceFolder = path.dirname(result.path);
    const oldStem = path.parse(result.path).name;
    const target = await freeTarget(moveFolder, path.basename(result.path));
    await moveFile(result.path, target);
    // The song is in the archive from here on, whatever happens to its companions.
    result.path = target;
    result.folder = path.dirname(target);
    result.localState = "moved";

    // Companion files follow the video's (possibly renumbered) name.
    const newStem = path.parse(target).name;
    for (const kind of ["lyric", "style"]) {
      const from = path.join(sourceFolder, sidecarFileName(oldStem, kind));
      if (!(await exists(from))) continue;
      await moveFile(from, await freeTarget(moveFolder, sidecarFileName(newStem, kind)));
    }

    if (title) {
      const archiveIndex = await readSongIndex(moveFolder);
      archiveIndex[newStem] = { title: String(title) };
      await writeFile(path.join(moveFolder, SONG_INDEX_FILE), JSON.stringify(archiveIndex, null, 2), "utf8");
      const sourceIndex = await readSongIndex(sourceFolder);
      if (sourceIndex[oldStem]) {
        delete sourceIndex[oldStem];
        await writeFile(path.join(sourceFolder, SONG_INDEX_FILE), JSON.stringify(sourceIndex, null, 2), "utf8");
      }
    }
  } catch (error) {
    result.localError = `업로드는 끝났지만 로컬 파일을 정리하지 못했습니다: ${error.message}`;
  }
}
