export interface FsPermissionDescriptor {
  mode?: 'read' | 'readwrite';
}

export interface FsWritableFileStream {
  write: (data: Blob | BufferSource | string) => Promise<void>;
  close: () => Promise<void>;
}

export interface FsFileHandle {
  kind: 'file';
  name: string;
  getFile: () => Promise<File>;
  createWritable: () => Promise<FsWritableFileStream>;
}

export interface FsDirectoryHandle {
  kind: 'directory';
  name: string;
  getFileHandle: (name: string, options?: { create?: boolean }) => Promise<FsFileHandle>;
  values: () => AsyncIterable<FsFileHandle | FsDirectoryHandle>;
  queryPermission?: (descriptor?: FsPermissionDescriptor) => Promise<PermissionState>;
  requestPermission?: (descriptor?: FsPermissionDescriptor) => Promise<PermissionState>;
}

declare global {
  interface Window {
    showDirectoryPicker?: (options?: {
      mode?: 'read' | 'readwrite';
      startIn?: 'desktop' | 'documents' | 'downloads' | 'music' | 'pictures' | 'videos';
    }) => Promise<FsDirectoryHandle>;
  }
}

export function isFileSystemAccessSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.showDirectoryPicker === 'function'
  );
}

export async function ensureDirectoryWritePermission(
  handle: FsDirectoryHandle
): Promise<boolean> {
  try {
    if (typeof handle.queryPermission === 'function') {
      const current = await handle.queryPermission({ mode: 'readwrite' });
      if (current === 'granted') return true;
    }
    if (typeof handle.requestPermission === 'function') {
      const next = await handle.requestPermission({ mode: 'readwrite' });
      return next === 'granted';
    }
    // Some environments expose handles without queryPermission/requestPermission
    return true;
  } catch {
    return false;
  }
}

export async function pickWritableDirectory(): Promise<FsDirectoryHandle | null> {
  if (!isFileSystemAccessSupported() || !window.showDirectoryPicker) {
    throw new Error(
      'Direct disk access requires a Chromium browser (Chrome, Edge, Opera) supporting the File System Access API.'
    );
  }
  try {
    return await window.showDirectoryPicker({ mode: 'readwrite' });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      return null;
    }
    throw err;
  }
}

function splitFileName(fileName: string): { stem: string; ext: string } {
  const dotIdx = fileName.lastIndexOf('.');
  if (dotIdx <= 0) {
    return { stem: fileName, ext: '' };
  }
  return {
    stem: fileName.slice(0, dotIdx),
    ext: fileName.slice(dotIdx),
  };
}

/**
 * Checks the directory for an existing file matching `desiredFileName` and
 * appends `_1`, `_2`, ... before the extension until an unused name is found.
 */
export async function resolveUniqueFileName(
  dirHandle: FsDirectoryHandle,
  desiredFileName: string
): Promise<string> {
  const { stem, ext } = splitFileName(desiredFileName);
  let candidate = desiredFileName;
  let counter = 1;

  while (true) {
    try {
      await dirHandle.getFileHandle(candidate, { create: false });
      candidate = `${stem}_${counter}${ext}`;
      counter += 1;
    } catch (err) {
      if (err instanceof DOMException && err.name === 'NotFoundError') {
        return candidate;
      }
      throw err;
    }
  }
}

/**
 * Writes `blob` directly into `dirHandle`, resolving name conflicts with `_1`, `_2`, ...
 * Returns the final file name written.
 */
export async function writeBlobToDirectory(
  dirHandle: FsDirectoryHandle,
  desiredFileName: string,
  blob: Blob
): Promise<string> {
  const allowed = await ensureDirectoryWritePermission(dirHandle);
  if (!allowed) {
    throw new Error(`Write permission denied for folder "${dirHandle.name}".`);
  }

  const finalName = await resolveUniqueFileName(dirHandle, desiredFileName);
  const fileHandle = await dirHandle.getFileHandle(finalName, { create: true });
  const writable = await fileHandle.createWritable();
  await writable.write(blob);
  await writable.close();
  return finalName;
}

/**
 * Searches `rootDir` (bounded depth) for the folder containing a video file
 * matching `targetName` and `targetSize`.
 */
export async function findDirectoryContainingFile(
  rootDir: FsDirectoryHandle,
  targetName: string,
  targetSize: number,
  maxDepth = 4
): Promise<FsDirectoryHandle | null> {
  if (maxDepth < 0) return null;
  const subdirs: FsDirectoryHandle[] = [];

  try {
    for await (const entry of rootDir.values()) {
      if (entry.kind === 'file') {
        if (entry.name === targetName) {
          try {
            const f = await entry.getFile();
            if (f.size === targetSize) {
              return rootDir;
            }
          } catch {
            // ignore unreadable file
          }
        }
      } else if (entry.kind === 'directory' && maxDepth > 0) {
        subdirs.push(entry);
      }
    }
  } catch {
    return null;
  }

  for (const sub of subdirs) {
    const found = await findDirectoryContainingFile(sub, targetName, targetSize, maxDepth - 1);
    if (found) return found;
  }
  return null;
}
