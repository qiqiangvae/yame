import type { AssertionOperator } from '../../types';
import type { ParsedExpression } from '../../lib/assertions';
import { t, type MessageKey } from '../../i18n';

export type ExpressionSource =
  | 'status'
  | 'duration'
  | 'size'
  | 'contentType'
  | 'text'
  | 'header'
  | 'json';

export const SOURCE_LABEL: Record<ExpressionSource, MessageKey> = {
  status: 'assertions.source.status',
  duration: 'assertions.source.duration',
  size: 'assertions.source.size',
  contentType: 'assertions.source.contentType',
  text: 'assertions.source.text',
  header: 'assertions.source.header',
  json: 'assertions.source.json',
};

export const OPERATOR_LABEL: Record<AssertionOperator, MessageKey> = {
  exists: 'assertions.op.exists',
  notExists: 'assertions.op.notExists',
  equals: 'assertions.op.equals',
  notEquals: 'assertions.op.notEquals',
  contains: 'assertions.op.contains',
  notContains: 'assertions.op.notContains',
  matches: 'assertions.op.matches',
  gt: 'assertions.op.gt',
  gte: 'assertions.op.gte',
  lt: 'assertions.op.lt',
  lte: 'assertions.op.lte',
};

export const LENGTH_SOURCES: ExpressionSource[] = [
  'contentType',
  'text',
  'header',
  'json',
];

export const BUILTIN_EXPRESSIONS: {
  code: string;
  template: string;
  labelKey: MessageKey;
}[] = [
  { code: 'status', template: 'status', labelKey: 'assertions.builtin.status' },
  { code: 'duration', template: 'duration', labelKey: 'assertions.builtin.duration' },
  { code: 'size', template: 'size', labelKey: 'assertions.builtin.size' },
  { code: 'contentType', template: 'contentType', labelKey: 'assertions.builtin.contentType' },
  { code: 'text', template: 'text', labelKey: 'assertions.builtin.text' },
  { code: 'header("Name")', template: 'header("Content-Type")', labelKey: 'assertions.builtin.header' },
  { code: 'json("$.path")', template: 'json("$.data")', labelKey: 'assertions.builtin.json' },
  { code: 'length(expr)', template: 'length(json("$.data"))', labelKey: 'assertions.builtin.length' },
];

export function describeValue(
  value: Extract<ParsedExpression, { kind: 'value' }>['value'],
): string {
  switch (value.kind) {
    case 'status':
      return t('assertions.parsed.status');
    case 'duration':
      return t('assertions.parsed.duration');
    case 'size':
      return t('assertions.parsed.size');
    case 'contentType':
      return t('assertions.parsed.contentType');
    case 'text':
      return t('assertions.parsed.text');
    case 'header':
      return t('assertions.parsed.header', { name: value.name });
    case 'json':
      return t('assertions.parsed.json', { path: value.path });
  }
}

export function describeParsed(parsed: ParsedExpression): string {
  if (parsed.kind === 'value') return describeValue(parsed.value);
  return t('assertions.parsed.lengthOf', { inner: describeValue(parsed.inner) });
}

export function badgeClass(badge: string): string {
  switch (badge) {
    case 'JSON':
    case 'LEN':
      return 'json';
    case 'HDR':
    case 'HTTP':
    case 'TYPE':
      return 'header';
    case 'TIME':
    case 'SIZE':
      return 'time';
    case 'TXT':
      return 'text';
    default:
      return 'text';
  }
}

export function badgeLabelKey(badge: string): MessageKey {
  switch (badge) {
    case 'JSON':
      return 'assertions.source.json';
    case 'LEN':
      return 'assertions.builtin.length';
    case 'HDR':
      return 'assertions.source.header';
    case 'TIME':
      return 'assertions.source.duration';
    case 'SIZE':
      return 'assertions.source.size';
    case 'HTTP':
      return 'assertions.source.status';
    case 'TYPE':
      return 'assertions.source.contentType';
    case 'TXT':
      return 'assertions.source.text';
    default:
      return 'assertions.expression';
  }
}
