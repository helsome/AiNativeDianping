export function cleanBlogText(raw: string): string {
  return raw
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/\r\n?/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export function blogExcerpt(raw: string, maxLength = 96): string {
  const plain = cleanBlogText(raw).replace(/\s+/g, ' ');
  if (plain.length <= maxLength) return plain;
  return `${plain.slice(0, maxLength).trimEnd()}…`;
}

export function formatDisplayTime(raw: string | null | undefined): string {
  if (!raw) return '时间未知';
  const normalized = raw.includes('T') ? raw : raw.replace(' ', 'T');
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return raw;
  return date.toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
}

export function categoryGlyph(name: string): string {
  if (/美食|餐|火锅|菜|吃|茶|咖啡|甜品|小吃|烧烤/.test(name)) return '♨';
  if (/KTV|歌|唱|影|演出/.test(name)) return '♪';
  if (/酒|夜|Live|清吧/.test(name)) return '✦';
  if (/健身|运动|球|泳|瑜伽/.test(name)) return '⚡';
  if (/轰趴|桌游|密室|玩|娱乐/.test(name)) return '◈';
  if (/亲子|儿童|母婴|乐园/.test(name)) return '☀';
  if (/SPA|水疗|养生|温泉/.test(name)) return '❀';
  if (/按摩|足疗|推拿|采耳/.test(name)) return '❋';
  if (/美睫|美甲|美妆/.test(name)) return '✧';
  if (/丽人|美发|造型|理发/.test(name)) return '✂';
  return '◉';
}

export function shopMonogram(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '附';
  if (/^[A-Za-z]{2}/.test(trimmed)) return trimmed.slice(0, 2).toUpperCase();
  const firstChinese = trimmed.match(/[\u4e00-\u9fa5]/);
  if (firstChinese) return firstChinese[0];
  return trimmed.slice(0, 2).toUpperCase();
}
