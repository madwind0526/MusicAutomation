import { useEffect, useRef, useState } from "react";
import { ArrowUp, Folder, X } from "lucide-react";
import { listFolder } from "../lib/filePicker";
import type { PendingFolderPickerRequest } from "../lib/filePicker";
import type { FolderListing } from "../types";

function joinPath(dirPath: string, name: string): string {
  const separator = dirPath.endsWith("\\") || dirPath.endsWith("/") ? "" : /\\/.test(dirPath) ? "\\" : "/";
  return `${dirPath}${separator}${name}`;
}

interface FolderPickerModalProps extends PendingFolderPickerRequest {
  onDone: () => void;
}

/**
 * A browser page can never read a real OS path back from a native dialog without Electron, so this
 * walks the filesystem through /api/browse instead - the server already runs on this machine.
 */
export function FolderPickerModal({ title, resolve, onDone }: FolderPickerModalProps) {
  const [listing, setListing] = useState<FolderListing | null>(null);
  const [pathInput, setPathInput] = useState("");
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const closeRef = useRef<HTMLButtonElement>(null);

  const load = async (dirPath?: string) => {
    setLoading(true);
    try {
      const result = await listFolder(dirPath);
      setListing(result);
      setPathInput(result.path);
      setError(result.error ?? "");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "폴더를 열지 못했습니다.");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void load();
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") finish(null);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function finish(path: string | null) {
    resolve(path);
    onDone();
  }

  return (
    <div className="modal-backdrop" onClick={() => finish(null)} role="presentation">
      <div className="song-dialog folder-picker-dialog" role="dialog" aria-modal="true" aria-label={title} onClick={(event) => event.stopPropagation()}>
        <header>
          <div><span className="eyebrow">FOLDER</span><h2>{title}</h2></div>
          <button ref={closeRef} type="button" className="icon-button" onClick={() => finish(null)} aria-label="닫기"><X /></button>
        </header>
        <div className="song-dialog-body">
          <div className="file-navigator-shortcuts">
            {listing?.shortcuts.map((shortcut) => (
              <button key={shortcut.path} type="button" className="ghost-button" onClick={() => void load(shortcut.path)}>
                {shortcut.label}
              </button>
            ))}
          </div>

          <div className="file-navigator-pathbar">
            <button
              type="button"
              className="icon-button"
              disabled={!listing?.parent}
              onClick={() => listing?.parent && void load(listing.parent)}
              title="상위 폴더로 이동"
            >
              <ArrowUp />
            </button>
            <input
              value={pathInput}
              onChange={(event) => setPathInput(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") void load(pathInput);
              }}
            />
          </div>

          <div className="file-navigator-list">
            {loading ? (
              <p className="library-status">불러오는 중...</p>
            ) : (listing?.entries.length ?? 0) === 0 ? (
              <p className="library-status">하위 폴더가 없습니다.</p>
            ) : (
              listing?.entries.map((entry) => (
                <button
                  key={entry.name}
                  type="button"
                  className="file-navigator-row"
                  onClick={() => listing && void load(joinPath(listing.path, entry.name))}
                >
                  <Folder size={15} /> {entry.name}
                </button>
              ))
            )}
          </div>

          {error && <p className="form-message">{error}</p>}
        </div>
        <footer>
          <span>{listing?.path}</span>
          <div className="dialog-actions">
            <button type="button" className="ghost-button" onClick={() => finish(null)}>취소</button>
            <button type="button" className="primary-button small" disabled={!listing || loading} onClick={() => listing && finish(listing.path)}>
              이 폴더 선택
            </button>
          </div>
        </footer>
      </div>
    </div>
  );
}
