import { describe, expect, it } from 'vitest';
import {
  blogExcerpt,
  categoryGlyph,
  cleanBlogText,
  formatDisplayTime,
  shopMonogram,
} from './format';

describe('consumer formatting helpers', () => {
  it('strips raw HTML breaks and tags into clean readable text', () => {
    expect(
      cleanBlogText('生活就是一半烟火<br>一半诗意<br/><br/><b>店名：九记冰厅</b>'),
    ).toBe('生活就是一半烟火\n一半诗意\n\n店名：九记冰厅');
    expect(blogExcerpt('第一行<br>第二行<br>第三行', 20)).toBe(
      '第一行 第二行 第三行',
    );
    expect(blogExcerpt('一二三四五六七八九十', 5)).toBe('一二三四五…');
  });

  it('maps shop categories to semantic glyphs and extracts clean monograms', () => {
    expect(categoryGlyph('美食')).toBe('♨');
    expect(categoryGlyph('KTV')).toBe('♪');
    expect(categoryGlyph('健身运动')).toBe('⚡');
    expect(categoryGlyph('丽人·美发')).toBe('✂');
    expect(shopMonogram('运河里杭帮菜')).toBe('运');
    expect(shopMonogram('Mamala(杭州远洋)')).toBe('MA');
  });

  it('formats ISO timestamps cleanly and falls back safely', () => {
    expect(formatDisplayTime('2026-11-24T09:08:26')).toContain('2026');
    expect(formatDisplayTime('2026-11-24T09:08:26')).toContain('09:08');
    expect(formatDisplayTime(null)).toBe('时间未知');
    expect(formatDisplayTime('not-a-date')).toBe('not-a-date');
  });
});
