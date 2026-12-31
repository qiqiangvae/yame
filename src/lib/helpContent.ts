import type { Locale } from '../i18n';
import { parseHelpMarkdown, type HelpDocs, type HelpSectionId } from './helpDocs';

import zhQuickstart from '../../help/zh/quickstart.md?raw';
import zhVariables from '../../help/zh/variables.md?raw';
import zhScript from '../../help/zh/script.md?raw';
import zhAssertions from '../../help/zh/assertions.md?raw';
import zhFlows from '../../help/zh/flows.md?raw';
import zhCli from '../../help/zh/cli.md?raw';
import zhShortcuts from '../../help/zh/shortcuts.md?raw';

import enQuickstart from '../../help/en/quickstart.md?raw';
import enVariables from '../../help/en/variables.md?raw';
import enScript from '../../help/en/script.md?raw';
import enAssertions from '../../help/en/assertions.md?raw';
import enFlows from '../../help/en/flows.md?raw';
import enCli from '../../help/en/cli.md?raw';
import enShortcuts from '../../help/en/shortcuts.md?raw';

const RAW: Record<Locale, Record<HelpSectionId, string>> = {
  zh: {
    quickstart: zhQuickstart,
    variables: zhVariables,
    script: zhScript,
    assertions: zhAssertions,
    flows: zhFlows,
    cli: zhCli,
    shortcuts: zhShortcuts,
  },
  en: {
    quickstart: enQuickstart,
    variables: enVariables,
    script: enScript,
    assertions: enAssertions,
    flows: enFlows,
    cli: enCli,
    shortcuts: enShortcuts,
  },
};

const parsed: Partial<Record<Locale, HelpDocs>> = {};

/** Parsed help docs for a locale, parsed once per locale. */
export function helpDocsFor(locale: Locale): HelpDocs {
  const cached = parsed[locale];
  if (cached) return cached;
  const docs: HelpDocs = {};
  for (const [id, source] of Object.entries(RAW[locale]) as Array<[HelpSectionId, string]>) {
    docs[id] = parseHelpMarkdown(id, source);
  }
  parsed[locale] = docs;
  return docs;
}
