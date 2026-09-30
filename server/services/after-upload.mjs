import { copyFile, mkdir, rename, rm, stat } from "node:fs/promises";
import path from "node:path";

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

/**
 * What happens to a song's video once it is safely on YouTube: nothing, moved to an archive folder
 * or deleted. Only the video is touched - the small -lyric.txt / -style.txt files stay where they
 * are. This never throws: the upload already succeeded, so a failed move is recorded on the song
 * (localError) instead of turning a published video into a failed upload.
 */
export async function applyAfterUpload(result, { afterUpload = "keep", moveFolder = "" } = {}) {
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
    const target = await freeTarget(moveFolder, path.basename(result.path));
    try {
      await rename(result.path, target);
    } catch (error) {
      // rename cannot cross drives, and the archive is usually on another one.
      if (error?.code !== "EXDEV") throw error;
      await copyFile(result.path, target);
      await rm(result.path, { force: true });
    }
    result.path = target;
    result.folder = path.dirname(target);
    result.localState = "moved";
  } catch (error) {
    result.localError = `업로드는 끝났지만 로컬 파일을 정리하지 못했습니다: ${error.message}`;
  }
}
