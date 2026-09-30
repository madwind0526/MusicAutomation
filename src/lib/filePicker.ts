import { api } from "../api";
import type { FolderListing } from "../types";

export interface FolderPickerRequest {
  title: string;
}

export interface PendingFolderPickerRequest extends FolderPickerRequest {
  resolve: (value: string | null) => void;
}

type HostListener = (request: PendingFolderPickerRequest | null) => void;

let hostListener: HostListener | null = null;

// FolderPickerHost registers itself here so callers (a plain onClick handler, not just JSX) can
// open the modal and await a chosen path without either side knowing about the other directly.
export function registerFolderPickerHost(listener: HostListener): () => void {
  hostListener = listener;
  return () => {
    if (hostListener === listener) hostListener = null;
  };
}

export function pickFolder(title = "폴더 선택"): Promise<string | null> {
  return new Promise((resolve) => {
    if (!hostListener) {
      resolve(null);
      return;
    }
    hostListener({ title, resolve });
  });
}

export function listFolder(dirPath?: string): Promise<FolderListing> {
  return api.browseFolder(dirPath);
}
