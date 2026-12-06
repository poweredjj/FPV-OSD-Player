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

function readDirectoryBatch(reader: DroppedFsDirectoryReader): Promise<DroppedFsEntry[]> {
  return new Promise((resolve) => {
    reader.readEntries(
      (entries) => resolve(entries),
      () => resolve([])
    );
  });
}

async function collectFilesFromEntry(entry: DroppedFsEntry): Promise<File[]> {
  if (entry.isFile && typeof entry.file === 'function') {
    const file = await new Promise<File | null>((resolve) => {
      entry.file!(
        (f) => resolve(f),
        () => resolve(null)
      );
    });
    return file ? [file] : [];
  }

  if (entry.isDirectory && typeof entry.createReader === 'function') {
    const reader = entry.createReader();
    const allChildren: DroppedFsEntry[] = [];
    // Chromium returns at most 100 entries per readEntries() call; loop until empty.
    while (true) {
      const batch = await readDirectoryBatch(reader);
      if (batch.length === 0) break;
      allChildren.push(...batch);
    }
    const nested = await Promise.all(allChildren.map((child) => collectFilesFromEntry(child)));
    return nested.flat();
  }

  return [];
}

/**
 * Extracts all dropped files synchronously during the drop event, optionally
 * traversing dropped folders recursively when `traverseDirectories` is enabled.
 */
export function extractDroppedFiles(
  dataTransfer: DataTransfer,
  traverseDirectories: boolean
): Promise<File[]> {
  const fallbackFiles = dataTransfer.files ? Array.from(dataTransfer.files) : [];

  if (!traverseDirectories) {
    return Promise.resolve(fallbackFiles);
  }

  const rawItems = dataTransfer.items ? Array.from(dataTransfer.items) : [];
  const entries: DroppedFsEntry[] = [];
  for (const item of rawItems) {
    if (item.kind !== 'file') continue;
    const maybeGetEntry = (
      item as DataTransferItem & { webkitGetAsEntry?: () => DroppedFsEntry | null }
    ).webkitGetAsEntry;
    if (typeof maybeGetEntry === 'function') {
      const entry = maybeGetEntry.call(item);
      if (entry) entries.push(entry);
    }
  }

  if (entries.length === 0) {
    return Promise.resolve(fallbackFiles);
  }

  const hasDirectoryEntry = entries.some((entry) => entry.isDirectory);
  return Promise.all(entries.map((entry) => collectFilesFromEntry(entry))).then((groups) => {
    const collected = groups.flat();
    if (collected.length > 0 || hasDirectoryEntry) {
      return collected;
    }
    return fallbackFiles;
  });
}
