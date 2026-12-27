import type {
  Assertion,
  AssertionOperator,
  AssertionRun,
  HttpResponse,
} from '../types';
import { queryJsonPath } from './jsonpath';
import { interpolate } from './wire';

/**
 * Pure response assertions.
 *
 * Mirrors `src-tauri/src/assertions.rs`: evaluating an assertion reads the
 * response and the current variables (only for `expected` interpolation) and
 * returns a result. It never writes variables, sends requests, runs hooks or
 * mutates the response.
 */

export const ASSERTION_OPERATORS: AssertionOperator[] = [
  'exists',
  'notExists',
  'equals',
  'notEquals',
  'contains',
  'notContains',
  'matches',
  'gt',
  'gte',
  'lt',
  'lte',
];

type ValueExpr =
  | { kind: 'status' }
  | { kind: 'duration' }
  | { kind: 'size' }
  | { kind: 'contentType' }
  | { kind: 'text' }
  | { kind: 'header'; name: string }
  | { kind: 'json'; path: string };

export type ParsedExpression =
  | { kind: 'value'; value: ValueExpr }
  | { kind: 'length'; inner: ValueExpr };

class Parser {
  private pos = 0;
  constructor(private readonly input: string) {}

  parse(): ParsedExpression {
    this.skipWs();
    if (!this.input) throw new Error('expression is empty');
    const ident = this.parseIdent();
    const expression =
      ident === 'length' ? this.parseLength() : this.wrapValue(this.parseValue(ident));
    this.skipWs();
    if (this.pos < this.input.length) {
      throw new Error(`unexpected input at: ${this.input.slice(this.pos)}`);
    }
    return expression;
  }

  private parseLength(): ParsedExpression {
    this.skipWs();
    this.expect('(');
    this.skipWs();
    const ident = this.parseIdent();
    const inner = this.parseValue(ident);
    this.skipWs();
    this.expect(')');
    if (inner.kind === 'status' || inner.kind === 'duration' || inner.kind === 'size') {
      throw new Error('length() only accepts text, contentType, header or json');
    }
    return { kind: 'length', inner };
  }

  private wrapValue(value: ValueExpr): ParsedExpression {
    return { kind: 'value', value };
  }

  private skipWs(): void {
    while (this.pos < this.input.length && /\s/.test(this.input[this.pos])) {
      this.pos += 1;
    }
  }

  private peek(): string | undefined {
    return this.input[this.pos];
  }

  private expect(char: string): void {
    const found = this.input[this.pos];
    if (found === undefined) {
      throw new Error(`expected '${char}', got end of expression`);
    }
    if (found !== char) {
      throw new Error(`expected '${char}', got '${found}'`);
    }
    this.pos += 1;
  }

  private parseIdent(): string {
    const start = this.pos;
    while (this.pos < this.input.length && /[A-Za-z0-9_]/.test(this.input[this.pos])) {
      this.pos += 1;
    }
    if (this.pos === start) throw new Error('expected an expression name');
    return this.input.slice(start, this.pos);
  }

  private parseString(): string {
    this.skipWs();
    const quote = this.input[this.pos];
    if (quote !== '"' && quote !== "'") {
      throw new Error(
        quote === undefined
          ? 'expected a quoted string'
          : `expected a quoted string, got '${quote}'`,
      );
    }
    this.pos += 1;
    let out = '';
    while (this.pos < this.input.length) {
      const char = this.input[this.pos];
      this.pos += 1;
      if (char === quote) return out;
      if (char === '\\') {
        const next = this.input[this.pos];
        if (next === undefined) throw new Error('unterminated escape sequence');
        this.pos += 1;
        if (next === 'n') out += '\n';
        else if (next === 't') out += '\t';
        else if (next === 'r') out += '\r';
        else out += next;
      } else {
        out += char;
      }
    }
    throw new Error('unterminated string');
  }

  private parseValue(ident: string): ValueExpr {
    switch (ident) {
      case 'status':
        return { kind: 'status' };
      case 'duration':
        return { kind: 'duration' };
      case 'size':
        return { kind: 'size' };
      case 'contentType':
        return { kind: 'contentType' };
      case 'text':
        return { kind: 'text' };
      case 'header': {
        this.skipWs();
        this.expect('(');
        const name = this.parseString();
        this.skipWs();
        this.expect(')');
        if (!name.trim()) throw new Error('header() requires a header name');
        return { kind: 'header', name };
      }
      case 'json': {
        this.skipWs();
        this.expect('(');
        this.skipWs();
        let path = '$';
        if (this.peek() !== ')') {
          path = this.parseString();
          this.skipWs();
        }
        this.expect(')');
        return { kind: 'json', path: path.trim() || '$' };
      }
      default:
        throw new Error(`unknown expression: ${ident}`);
    }
  }
}

export function parseExpression(raw: string): ParsedExpression {
  return new Parser(raw.trim()).parse();
}

const NUMBER_RE = /^[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?$/;

function parseFiniteNumber(raw: string): number | null {
  const trimmed = raw.trim();
  if (!NUMBER_RE.test(trimmed)) return null;
  const value = Number(trimmed);
  return Number.isFinite(value) ? value : null;
}

function scalarText(value: unknown): string | null {
  if (typeof value === 'string') return value;
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return String(value);
  if (value === null) return 'null';
  return null;
}

function displayValue(value: unknown): string {
  if (typeof value === 'string') return JSON.stringify(value);
  if (value === null) return 'null';
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function displayExpected(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return JSON.stringify(raw);
  if (
    parseFiniteNumber(trimmed) !== null ||
    trimmed === 'true' ||
    trimmed === 'false' ||
    trimmed === 'null'
  ) {
    return trimmed;
  }
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try {
      JSON.parse(trimmed);
      return trimmed;
    } catch {
      // fall through to quote it as a string
    }
  }
  return JSON.stringify(raw);
}

function deepEqual(left: unknown, right: unknown): boolean {
  if (left === right) return true;
  if (typeof left !== typeof right) return false;
  if (Array.isArray(left) && Array.isArray(right)) {
    return (
      left.length === right.length &&
      left.every((item, index) => deepEqual(item, right[index]))
    );
  }
  if (
    left !== null &&
    right !== null &&
    typeof left === 'object' &&
    typeof right === 'object' &&
    !Array.isArray(left) &&
    !Array.isArray(right)
  ) {
    const leftKeys = Object.keys(left);
    const rightKeys = Object.keys(right);
    if (leftKeys.length !== rightKeys.length) return false;
    return leftKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(right, key) &&
        deepEqual(
          (left as Record<string, unknown>)[key],
          (right as Record<string, unknown>)[key],
        ),
    );
  }
  return false;
}

function valueMatchesExpected(value: unknown, expected: string): boolean {
  if (value !== null && typeof value === 'object') {
    let parsed: unknown;
    try {
      parsed = JSON.parse(expected.trim());
    } catch {
      throw new Error('expected must be valid JSON for object/array comparison');
    }
    return deepEqual(value, parsed);
  }
  return scalarText(value) === expected;
}

function valueContains(value: unknown, expected: string): boolean {
  if (typeof value === 'string') return value.includes(expected);
  if (Array.isArray(value)) {
    return value.some((item) => valueMatchesExpected(item, expected));
  }
  throw new Error(`contains requires a string or array, got ${displayValue(value)}`);
}

function valueMatches(value: unknown, expected: string): boolean {
  const text = scalarText(value);
  if (text === null) {
    throw new Error(`matches requires a scalar value, got ${displayValue(value)}`);
  }
  let regex: RegExp;
  try {
    regex = new RegExp(expected);
  } catch (error) {
    throw new Error(
      `Invalid regex: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
  return regex.test(text);
}

function numericComparable(value: unknown): number | null {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return value.length;
  if (Array.isArray(value)) return value.length;
  return null;
}

function compareNumeric(value: unknown, expected: string, operator: string): boolean {
  const expectedNumber = parseFiniteNumber(expected);
  if (expectedNumber === null) throw new Error('expected must be a number');
  const actualNumber = numericComparable(value);
  if (actualNumber === null) {
    throw new Error(
      `${operator} requires a number, string or array, got ${displayValue(value)}`,
    );
  }
  switch (operator) {
    case 'gt':
      return actualNumber > expectedNumber;
    case 'gte':
      return actualNumber >= expectedNumber;
    case 'lt':
      return actualNumber < expectedNumber;
    case 'lte':
      return actualNumber <= expectedNumber;
    default:
      return false;
  }
}

function failureMessage(
  operator: string,
  actual: string,
  expected: string,
  expectedDisplay: string,
): string {
  switch (operator) {
    case 'equals':
      return `expected ${expectedDisplay}, got ${actual}`;
    case 'notEquals':
      return `expected not ${expectedDisplay}, got ${actual}`;
    case 'contains':
      return `expected to contain ${expectedDisplay}, got ${actual}`;
    case 'notContains':
      return `expected not to contain ${expectedDisplay}, got ${actual}`;
    case 'matches':
      return `expected to match ${expectedDisplay}, got ${actual}`;
    case 'gt':
      return `expected > ${expectedDisplay}, got ${actual}`;
    case 'gte':
      return `expected >= ${expectedDisplay}, got ${actual}`;
    case 'lt':
      return `expected < ${expectedDisplay}, got ${actual}`;
    case 'lte':
      return `expected <= ${expectedDisplay}, got ${actual}`;
    default:
      return `expected ${expected}, got ${actual}`;
  }
}

function formatSummary(left: string, operator: string, expectedDisplay?: string): string {
  if (operator === 'exists' || operator === 'notExists') {
    return `${left} ${operator}`.trim();
  }
  return `${left} ${operator} ${expectedDisplay ?? ''}`.trim();
}

export function formatAssertionExpression(
  assertion: Pick<Assertion, 'expression' | 'operator' | 'expected'>,
): string {
  return formatSummary(
    assertion.expression.trim(),
    assertion.operator.trim(),
    displayExpected(assertion.expected),
  );
}

type Evaluated = { found: false } | { found: true; value: unknown };

function evaluateValue(expr: ValueExpr, response: HttpResponse): Evaluated {
  switch (expr.kind) {
    case 'status':
      return { found: true, value: response.status };
    case 'duration':
      return { found: true, value: response.timeMs };
    case 'size':
      return { found: true, value: response.size };
    case 'contentType':
      return response.contentType === null
        ? { found: false }
        : { found: true, value: response.contentType };
    case 'text':
      return response.bodyText === null
        ? { found: false }
        : { found: true, value: response.bodyText };
    case 'header': {
      const wanted = expr.name.trim().toLowerCase();
      const values = response.headers
        .filter(([key]) => key.toLowerCase() === wanted)
        .map(([, value]) => value);
      if (!values.length) return { found: false };
      return { found: true, value: values.length === 1 ? values[0] : values };
    }
    case 'json': {
      if (response.bodyText === null) throw new Error('Response has no body');
      let root: unknown;
      try {
        root = JSON.parse(response.bodyText);
      } catch {
        throw new Error('Response body is not valid JSON');
      }
      const result = queryJsonPath(root, expr.path);
      if (!result.found) return { found: false };
      return {
        found: true,
        value: result.values.length === 1 ? result.values[0] : result.values,
      };
    }
  }
}

function evaluateExpression(expr: ParsedExpression, response: HttpResponse): Evaluated {
  if (expr.kind === 'value') return evaluateValue(expr.value, response);
  const actual = evaluateValue(expr.inner, response);
  if (!actual.found) return actual;
  const value = actual.value;
  if (typeof value === 'string') return { found: true, value: value.length };
  if (Array.isArray(value)) return { found: true, value: value.length };
  if (value !== null && typeof value === 'object') {
    return { found: true, value: Object.keys(value).length };
  }
  throw new Error(
    `length() requires a string, array or object, got ${displayValue(value)}`,
  );
}

function isOperator(value: string): value is AssertionOperator {
  return (ASSERTION_OPERATORS as string[]).includes(value);
}

function evaluateOne(
  assertion: Assertion,
  response: HttpResponse,
  variables: Map<string, string>,
): AssertionRun {
  const left = assertion.expression.trim();
  const operator = assertion.operator.trim();
  const name = assertion.name.trim() || 'Untitled assertion';
  const run: AssertionRun = {
    assertionId: assertion.id,
    name,
    expression: formatAssertionExpression(assertion),
    status: 'skipped',
    actual: null,
    expected: null,
    message: null,
  };
  if (!assertion.enabled) {
    run.message = 'Disabled';
    return run;
  }
  if (!isOperator(operator)) {
    run.status = 'failed';
    run.message = `Unknown operator: ${operator}`;
    return run;
  }
  let expression: ParsedExpression;
  try {
    expression = parseExpression(left);
  } catch (error) {
    run.status = 'failed';
    run.message = `Invalid expression: ${error instanceof Error ? error.message : String(error)}`;
    return run;
  }

  const usesExpected = operator !== 'exists' && operator !== 'notExists';
  let expected = assertion.expected;
  let expectedDisplay: string | undefined;
  if (usesExpected) {
    const missing = new Set<string>();
    expected = interpolate(assertion.expected, variables, missing);
    expectedDisplay = displayExpected(expected);
    run.expected = expectedDisplay;
    run.expression = formatSummary(left, operator, expectedDisplay);
    if (missing.size) {
      run.status = 'failed';
      run.message = `Unresolved variable: ${[...missing].join(', ')}`;
      return run;
    }
  } else {
    run.expression = formatSummary(left, operator);
  }

  let actual: Evaluated;
  try {
    actual = evaluateExpression(expression, response);
  } catch (error) {
    run.status = 'failed';
    run.message = error instanceof Error ? error.message : String(error);
    return run;
  }
  if (!actual.found) {
    if (operator === 'notExists') {
      run.status = 'ok';
    } else {
      run.status = 'failed';
      run.message = `Not found: ${left}`;
    }
    return run;
  }
  const actualDisplay = displayValue(actual.value);
  run.actual = actualDisplay;
  if (operator === 'notExists') {
    run.status = 'failed';
    run.message = `Expected not to exist, got ${actualDisplay}`;
    return run;
  }

  try {
    let matched: boolean;
    switch (operator) {
      case 'exists':
        matched = true;
        break;
      case 'equals':
        matched = valueMatchesExpected(actual.value, expected);
        break;
      case 'notEquals':
        matched = !valueMatchesExpected(actual.value, expected);
        break;
      case 'contains':
        matched = valueContains(actual.value, expected);
        break;
      case 'notContains':
        matched = !valueContains(actual.value, expected);
        break;
      case 'matches':
        matched = valueMatches(actual.value, expected);
        break;
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
        matched = compareNumeric(actual.value, expected, operator);
        break;
    }
    if (matched) {
      run.status = 'ok';
    } else {
      run.status = 'failed';
      run.message = failureMessage(
        operator,
        actualDisplay,
        expected,
        expectedDisplay ?? '',
      );
    }
  } catch (error) {
    run.status = 'failed';
    run.message = error instanceof Error ? error.message : String(error);
  }
  return run;
}

export function evaluateAssertions(
  assertions: Assertion[],
  response: HttpResponse,
  variables: Map<string, string>,
): AssertionRun[] {
  return assertions.map((assertion) => evaluateOne(assertion, response, variables));
}

export interface AssertionStats {
  total: number;
  enabled: number;
  passed: number;
  failed: number;
  skipped: number;
}

export function assertionStats(runs: AssertionRun[]): AssertionStats {
  const skipped = runs.filter((run) => run.status === 'skipped').length;
  const passed = runs.filter((run) => run.status === 'ok').length;
  const failed = runs.filter((run) => run.status === 'failed').length;
  return {
    total: runs.length,
    enabled: runs.length - skipped,
    passed,
    failed,
    skipped,
  };
}

/** Operators whose expected value the actual value can stand in for. */
const EXPECTED_FROM_ACTUAL: AssertionOperator[] = [
  'equals',
  'notEquals',
  'contains',
  'notContains',
];

/**
 * The `expected` text that writes the value just returned: display quotes are
 * dropped for strings, everything else keeps the literal JSON form.
 */
export function expectedFromActual(
  assertion: Pick<Assertion, 'operator'>,
  actual: string | null | undefined,
): string | null {
  if (!EXPECTED_FROM_ACTUAL.includes(assertion.operator)) return null;
  if (actual === null || actual === undefined) return null;
  try {
    const parsed: unknown = JSON.parse(actual);
    return typeof parsed === 'string' ? parsed : actual;
  } catch {
    return actual;
  }
}

export function assertionBadge(assertion: Pick<Assertion, 'expression'>): string {
  try {
    const parsed = parseExpression(assertion.expression);
    if (parsed.kind === 'length') return 'LEN';
    switch (parsed.value.kind) {
      case 'json':
        return 'JSON';
      case 'header':
        return 'HDR';
      case 'duration':
        return 'TIME';
      case 'size':
        return 'SIZE';
      case 'status':
        return 'HTTP';
      case 'text':
        return 'TXT';
      case 'contentType':
        return 'TYPE';
    }
  } catch {
    return 'EXPR';
  }
}
