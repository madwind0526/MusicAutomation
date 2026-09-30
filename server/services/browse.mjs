import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import path from "node:path";

/** Quick links shown above the folder list in the built-in folder picker. */
export function browseShortcuts() {
  const home = homedir();
  return [
    { label: "바탕화면", path: path.join(home, "Desktop") },
    { label: "문서", path: path.join(home, "Documents") },
    { label: "다운로드", path: path.join(home, "Downloads") },
    { label: "프로젝트 폴더", path: process.cwd() },
  ];
}

/**
 * Lists the subfolders of a directory for the output-folder picker. There is no Electron shell in
 * this app, so the browser can never see a real OS path on its own - this is the server doing the
 * one thing a page in a browser tab structurally cannot: reading the local filesystem and handing
 * back absolute paths. Only directories are returned, since this picker never needs to show files.
 * Errors are returned instead of thrown so the picker can show a message instead of a blank modal.
 */
export async function listDirectory(dirPath) {
  const target = dirPath && dirPath.trim() ? path.resolve(dirPath.trim()) : homedir();
  const shortcuts = browseShortcuts();

  try {
    const info = await stat(target);
    if (!info.isDirectory()) throw new Error("폴더가 아닙니다.");

    const rawEntries = await readdir(target, { withFileTypes: true });
    const entries = rawEntries
      .filter((entry) => entry.isDirectory() && !entry.name.startsWith("."))
      .map((entry) => ({ name: entry.name, isDirectory: true }))
      .sort((a, b) => a.name.localeCompare(b.name, "ko"));
    const parent = path.dirname(target);

    return { path: target, parent: parent === target ? null : parent, entries, shortcuts };
  } catch (error) {
    return {
      path: target,
      parent: null,
      entries: [],
      shortcuts,
      error: error instanceof Error ? error.message : "폴더를 열지 못했습니다.",
    };
  }
}
