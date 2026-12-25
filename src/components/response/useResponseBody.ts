import { useMemo } from 'react';
import { save } from '@tauri-apps/plugin-dialog';
import { api } from '../../api';
import { useT } from '../../i18n';
import { useApp } from '../../store';
import type { HttpResponse } from '../../types';
import { contentTypeKind } from '../../lib/format';
import { prettyBody } from '../../lib/body';
import {
  makeSaveFileName,
  saveExtensionFor,
  type SaveExtension,
} from './responseUtils';

export interface ResponseBodyModel {
  hasTextBody: boolean;
  hasBinaryBody: boolean;
  kind: ReturnType<typeof contentTypeKind>;
  jsonEligible: boolean;
  prettyUsable: boolean;
  effectivePretty: boolean;
  displayText: string | null;
}

/** Shared display model for every read-only response body surface. */
export function useResponseBodyModel(
  response: HttpResponse | null | undefined,
  pretty = true,
): ResponseBodyModel {
  const bodyText = response?.bodyText ?? null;
  const hasTextBody = bodyText !== null && bodyText.length > 0;
  const hasBinaryBody = Boolean(response?.bodyBase64);
  const kind = contentTypeKind(response?.contentType ?? null);
  const parsed = useMemo(() => prettyBody(bodyText), [bodyText]);
  const jsonEligible = hasTextBody && (kind === 'json' || parsed?.ok === true);
  const prettyUsable = jsonEligible && parsed?.ok === true;
  const effectivePretty = pretty && prettyUsable;
  const displayText = hasTextBody
    ? effectivePretty && parsed?.ok
      ? parsed.text
      : bodyText
    : null;

  return {
    hasTextBody,
    hasBinaryBody,
    kind,
    jsonEligible,
    prettyUsable,
    effectivePretty,
    displayText,
  };
}

type Toast = ReturnType<typeof useApp.getState>['toast'];

/** Shared save-to-file flow for response bodies. */
export function useResponseSave(
  response: HttpResponse | null | undefined,
  displayText: string | null,
  jsonEligible: boolean,
  toast: Toast,
) {
  const t = useT();
  const saveExtension: SaveExtension = saveExtensionFor(response, jsonEligible);
  const filterName =
    saveExtension === 'json'
      ? t('response.saveFilter.json')
      : saveExtension === 'txt'
        ? t('response.saveFilter.text')
        : t('response.saveFilter.binary');

  const handleSave = async () => {
    if (!response) return;
    const isBase64 = displayText === null && Boolean(response.bodyBase64);
    if (displayText === null && !isBase64) return;
    const contents = isBase64 ? (response.bodyBase64 ?? '') : (displayText ?? '');
    try {
      const path = await save({
        defaultPath: makeSaveFileName(response.status, saveExtension),
        filters: [{ name: filterName, extensions: [saveExtension] }],
      });
      if (!path) return;
      await api.writeExportFile(path, contents, isBase64);
      toast('success', t('response.saved'));
    } catch (error) {
      toast('error', t('response.saveFailed', { error: String(error) }));
    }
  };

  return { saveExtension, filterName, handleSave };
}
