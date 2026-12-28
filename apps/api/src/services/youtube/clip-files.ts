/** Where creator clips live on disk: STORAGE_PATH/creator-clips/<id>/<name>. */
import path from "node:path";
import { storageRoot } from "../shorts/storage.js";

export const clipsRoot = () => path.join(storageRoot(), "creator-clips");
export const clipDir = (id: string) => path.join(clipsRoot(), id);
export const clipFile = (id: string, name: string) => path.join(clipDir(id), path.basename(name));
