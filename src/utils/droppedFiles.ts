import type { FsDirectoryHandle } from './diskAccess';

export interface DroppedExtractionResult {
  files: File[];
  hadDirectory: boolean;
  directoryBlocked: boolean;
  sourceDirByFile?: Map<File, FsDirectoryHandle>;
}

interface DroppedFsDirectoryReader {
  readEntries: (
    successCallback: (entries: DroppedFsEntry[]) => void,
    errorCallback?: (err: unknown) => void
  ) => void;
}

interface DroppedFsEntry {
  isFile: boolean;
  isDirectory: boolean;
  name: string;
  file?: (
    successCallback: (file: File) => void,
    errorCallback?: (err: unknown) => void
  ) => void;
  createReader?: () => DroppedFsDirectoryReader;
}

interface DroppedFsHandle {
  kind: 'file' | 'directory';
  name: string;
  getFile?: () => Promise<File>;
  values?: () => AsyncIterable<DroppedFsHandle>;
}

function readDirectoryBatch(
  reader: DroppedFsDirectoryReader
): Promise<{ entries: DroppedFsEntry[]; error: boolean }> {
  return new Promise((resolve) => {
    try {
      reader.readEntries(
        (entries) => resolve({ entries, error: false }),
        () => resolve({ entries: [], error: true })
      );
    } catch {
      resolve({ entries: [], error: true });
    }
  });
}

async function collectFilesFromEntry(
  entry: DroppedFsEntry,
  insideDirectory = false
): Promise<{ files: File[]; hadDirectory: boolean; hadError: boolean; directoryReadSucceeded: boolean }> {
  if (entry.isFile && typeof entry.file === 'function') {
    if (insideDirectory && /\.png$/i.test(entry.name)) {
      return { files: [], hadDirectory: false, hadError: false, directoryReadSucceeded: false };
    }
    const file = await new Promise<File | null>((resolve) => {
      try {
        entry.file!(
          (f) => resolve(f),
          () => resolve(null)
        );
      } catch {
        resolve(null);
      }
    });
    return {
      files: file ? [file] : [],
      hadDirectory: false,
      hadError: file === null,
      directoryReadSucceeded: false,
    };
  }

  if (entry.isDirectory && typeof entry.createReader === 'function') {
    const reader = entry.createReader();
    const allChildren: DroppedFsEntry[] = [];
    let hadError = false;
    // Chromium returns at most 100 entries per readEntries() call; loop until empty.
    while (true) {
      const { entries, error } = await readDirectoryBatch(reader);
      if (error) {
        hadError = true;
        break;
      }
      if (entries.length === 0) break;
      allChildren.push(...entries);
    }
    const nested = await Promise.all(
      allChildren.map((child) => collectFilesFromEntry(child, true))
    );
    return {
      files: nested.flatMap((r) => r.files),
      hadDirectory: true,
      hadError: hadError || nested.some((r) => r.hadError),
      directoryReadSucceeded: !hadError,
    };
  }

  return {
    files: [],
    hadDirectory: entry.isDirectory,
    hadError: false,
    directoryReadSucceeded: false,
  };
}

async function collectFilesFromFsHandle(
  handle: DroppedFsHandle,
  insideDirectory = false,
  parentDir: FsDirectoryHandle | null = null,
  sourceDirByFile?: Map<File, FsDirectoryHandle>
): Promise<{ files: File[]; hadDirectory: boolean; hadError: boolean; directoryReadSucceeded: boolean }> {
  if (handle.kind === 'file' && typeof handle.getFile === 'function') {
    if (insideDirectory && /\.png$/i.test(handle.name)) {
      return { files: [], hadDirectory: false, hadError: false, directoryReadSucceeded: false };
    }
    try {
      const f = await handle.getFile();
      if (f && parentDir && sourceDirByFile) {
        sourceDirByFile.set(f, parentDir);
      }
      return { files: f ? [f] : [], hadDirectory: false, hadError: false, directoryReadSucceeded: false };
    } catch {
      return { files: [], hadDirectory: false, hadError: true, directoryReadSucceeded: false };
    }
  }

  if (handle.kind === 'directory' && typeof handle.values === 'function') {
    const dirHandle = handle as unknown as FsDirectoryHandle;
    const files: File[] = [];
    let hadError = false;
    try {
      for await (const child of handle.values()) {
        const res = await collectFilesFromFsHandle(child, true, dirHandle, sourceDirByFile);
        files.push(...res.files);
        if (res.hadError) hadError = true;
      }
    } catch {
      hadError = true;
    }
    return { files, hadDirectory: true, hadError, directoryReadSucceeded: !hadError };
  }

  return { files: [], hadDirectory: false, hadError: false, directoryReadSucceeded: false };
}

/**
 * Extracts all dropped files synchronously during the drop event, optionally
 * traversing dropped folders recursively via both webkitGetAsEntry and getAsFileSystemHandle.
 */
export function extractDroppedFiles(
  dataTransfer: DataTransfer,
  traverseDirectories: boolean
): Promise<DroppedExtractionResult> {
  // Inspect DataTransferItemList synchronously BEFORE accessing fallback FileList
  const rawItems = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  const fallbackFiles = dataTransfer.files ? Array.from(dataTransfer.files) : [];

  if (!traverseDirectories) {
    return Promise.resolve({
      files: fallbackFiles,
      hadDirectory: false,
      directoryBlocked: false,
    });
  }

  interface SyncCapturedItem {
    entry: DroppedFsEntry | null;
    handlePromise: Promise<DroppedFsHandle | null> | null;
    fallbackFile: File | null;
  }

  const captured: SyncCapturedItem[] = [];
  for (const item of rawItems) {
    if (item.kind !== 'file') continue;
    const dtItem = item as DataTransferItem & {
      webkitGetAsEntry?: () => DroppedFsEntry | null;
      getAsFileSystemHandle?: () => Promise<DroppedFsHandle | null>;
    };

    let entry: DroppedFsEntry | null = null;
    if (typeof dtItem.webkitGetAsEntry === 'function') {
      try {
        entry = dtItem.webkitGetAsEntry() ?? null;
      } catch {
        entry = null;
      }
    }

    let handlePromise: Promise<DroppedFsHandle | null> | null = null;
    if (typeof dtItem.getAsFileSystemHandle === 'function') {
      try {
        handlePromise = dtItem.getAsFileSystemHandle().catch(() => null);
      } catch {
        handlePromise = null;
      }
    }

    let fallbackFile: File | null = null;
    try {
      fallbackFile = item.getAsFile();
    } catch {
      fallbackFile = null;
    }

    captured.push({ entry, handlePromise, fallbackFile });
  }

  if (captured.length === 0) {
    return Promise.resolve({
      files: fallbackFiles,
      hadDirectory: false,
      directoryBlocked: false,
    });
  }

  const sourceDirByFile = new Map<File, FsDirectoryHandle>();

  return Promise.all(
    captured.map(async ({ entry, handlePromise, fallbackFile }) => {
      let hadDirectory = Boolean(entry?.isDirectory);
      let hadError = false;
      let directoryReadSucceeded = false;

      // Prefer FileSystemHandle first when available so dropped folders retain
      // writable parent directory handles for every extracted video file.
      if (handlePromise) {
        const handle = await handlePromise;
        if (handle) {
          if (handle.kind === 'directory') hadDirectory = true;
          const res = await collectFilesFromFsHandle(handle, false, null, sourceDirByFile);
          hadDirectory = hadDirectory || res.hadDirectory;
          hadError = hadError || res.hadError;
          directoryReadSucceeded = directoryReadSucceeded || res.directoryReadSucceeded;
          if (res.files.length > 0) {
            return { files: res.files, hadDirectory, directoryBlocked: false };
          }
        }
      }

      if (entry) {
        const res = await collectFilesFromEntry(entry);
        hadDirectory = hadDirectory || res.hadDirectory;
        hadError = hadError || res.hadError;
        directoryReadSucceeded = directoryReadSucceeded || res.directoryReadSucceeded;
        if (res.files.length > 0) {
          return { files: res.files, hadDirectory, directoryBlocked: false };
        }
      }

      // Detect raw directory placeholder File (0-byte extensionless directory entry when entry/handle APIs failed)
      const looksLikeRawDirectory =
        Boolean(fallbackFile) &&
        fallbackFile!.size === 0 &&
        fallbackFile!.type === '' &&
        !/\.[a-z0-9]{1,8}$/i.test(fallbackFile!.name);

      if (hadDirectory || looksLikeRawDirectory) {
        return {
          files: [] as File[],
          hadDirectory: true,
          directoryBlocked: !directoryReadSucceeded && (hadError || looksLikeRawDirectory),
        };
      }

      return {
        files: fallbackFile ? [fallbackFile] : [],
        hadDirectory: false,
        directoryBlocked: false,
      };
    })
  ).then((results) => {
    const files = results.flatMap((r) => r.files);
    const hadDirectory = results.some((r) => r.hadDirectory);
    const directoryBlocked = files.length === 0 && results.some((r) => r.directoryBlocked);
    return { files, hadDirectory, directoryBlocked, sourceDirByFile };
  });
}
