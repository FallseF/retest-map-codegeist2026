import { MAX_REVISION_LENGTH } from './engine';
import { AppError } from './errors';

type Payload = Record<string, unknown>;

export function readText(payload: Payload, field: string, label: string, maxLength = 120): string {
  const value = payload[field];
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) throw new AppError('INVALID_INPUT', `${label} is required.`);
  if (text.length > maxLength) throw new AppError('INVALID_INPUT', `${label} must be ${maxLength} characters or fewer.`);
  return text;
}

export function readOptionalText(payload: Payload, field: string, label: string, maxLength = 120): string | undefined {
  const value = payload[field];
  if (value === undefined || value === null || (typeof value === 'string' && !value.trim())) return undefined;
  return readText(payload, field, label, maxLength);
}

export function readRevision(payload: Payload, field: string, label: string): string {
  return readText(payload, field, label, MAX_REVISION_LENGTH);
}

export function readTextList(payload: Payload, field: string, label: string, maxItems = 40, maxLength = 80): string[] {
  const value = payload[field] ?? [];
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new AppError('INVALID_INPUT', `${label} must be a list of text values.`);
  }
  const items = [...new Set((value as string[]).map((item) => item.trim()).filter(Boolean))];
  if (items.length > maxItems) throw new AppError('INVALID_INPUT', `${label} can hold at most ${maxItems} entries.`);
  if (items.some((item) => item.length > maxLength)) throw new AppError('INVALID_INPUT', `${label} entries must be ${maxLength} characters or fewer.`);
  return items;
}

export function readIssueKey(payload: Payload, field: string): string {
  const key = readText(payload, field, 'Work item key', 60).toUpperCase();
  if (!/^[A-Z][A-Z0-9_]*-[1-9]\d*$/.test(key)) {
    throw new AppError('INVALID_INPUT', `"${key}" does not look like a Jira work item key. Example: LAB-12.`);
  }
  return key;
}

export function readChoice<T extends string>(payload: Payload, field: string, label: string, choices: readonly T[]): T {
  const value = payload[field];
  if (typeof value !== 'string' || !choices.includes(value as T)) {
    throw new AppError('INVALID_INPUT', `${label} must be one of: ${choices.join(', ')}.`);
  }
  return value as T;
}
