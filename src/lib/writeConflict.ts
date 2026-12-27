/**
 * The storage write lock (`src-tauri/src/storage.rs`) refuses a save when the
 * file on disk is no longer the one this process last read — the CLI wrote it
 * in between. The command rejects with the conflict sentence, which starts
 * with the `WRITE_CONFLICT` prefix; this is the one place that reads it.
 */
const CONFLICT_PREFIX = 'write-conflict';

/** True when `error` is a save the other process got to first. */
export function isWriteConflict(error: unknown): boolean {
  const message = typeof error === 'string' ? error : String(error);
  return message.includes(CONFLICT_PREFIX);
}