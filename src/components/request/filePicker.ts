import { open } from '@tauri-apps/plugin-dialog';
import { basename } from '../../lib/format';

export interface PickedFile {
  path: string;
  name: string;
}

/** Open the native file picker and return the selected path. */
export async function pickFile(title = 'Choose a file'): Promise<PickedFile | null> {
  const selected = await open({
    multiple: false,
    directory: false,
    title,
  });
  if (typeof selected !== 'string' || !selected) return null;
  return { path: selected, name: basename(selected) };
}