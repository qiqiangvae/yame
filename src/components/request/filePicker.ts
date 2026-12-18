import { open } from '@tauri-apps/plugin-dialog';
import { basename } from '../../lib/format';
import { t } from '../../i18n';

export interface PickedFile {
  path: string;
  name: string;
}

/** Open the native file picker and return the selected path. */
export async function pickFile(title?: string): Promise<PickedFile | null> {
  const selected = await open({
    multiple: false,
    directory: false,
    title: title ?? t('kv.chooseFile'),
  });
  if (typeof selected !== 'string' || !selected) return null;
  return { path: selected, name: basename(selected) };
}