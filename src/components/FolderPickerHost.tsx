import { useEffect, useState } from "react";
import { registerFolderPickerHost } from "../lib/filePicker";
import type { PendingFolderPickerRequest } from "../lib/filePicker";
import { FolderPickerModal } from "./FolderPickerModal";

// Mounted once near the app root (see App.tsx). Listens for pickFolder() calls from anywhere in
// the app - including plain onClick handlers with no JSX of their own - and renders the modal for
// whichever request is currently pending.
export function FolderPickerHost() {
  const [request, setRequest] = useState<PendingFolderPickerRequest | null>(null);

  useEffect(() => registerFolderPickerHost(setRequest), []);

  if (!request) return null;
  return <FolderPickerModal {...request} onDone={() => setRequest(null)} />;
}
