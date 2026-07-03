import { describe, expect, it } from 'vitest';
import { routing } from './routing';
import ko from '../../messages/ko.json';
import en from '../../messages/en.json';

describe('i18n routing', () => {
  it('defaults to ko with ko + en available', () => {
    expect(routing.defaultLocale).toBe('ko');
    expect(routing.locales).toEqual(['ko', 'en']);
  });
  it('ko and en message catalogs share the same keys', () => {
    const flat = (o: Record<string, unknown>, p = ''): string[] =>
      Object.entries(o).flatMap(([k, v]) =>
        v && typeof v === 'object'
          ? flat(v as Record<string, unknown>, `${p}${k}.`)
          : [`${p}${k}`]);
    expect(flat(ko).sort()).toEqual(flat(en).sort());
  });
});
