// Split note HTML into lines, keeping the tags within each line. Blank lines are dropped,
// so an index here is a meal line's line_index.
export function splitHtmlLines(html: string): string[] {
  const normalized = html
    .replace(/\r\n?/g, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/div>\s*<div>/gi, '\n')
    .replace(/<div>/gi, '\n')
    .replace(/<\/div>/gi, '')
    .replace(/<\/p>\s*<p[^>]*>/gi, '\n')
    .replace(/<p[^>]*>/gi, '\n')
    .replace(/<\/p>/gi, '');

  return normalized.split('\n').filter(line => {
    const textContent = line.replace(/<[^>]*>/g, '').trim();
    return textContent.length > 0;
  });
}

// Join lines back into note HTML: first line bare, the rest in <div>s.
export function joinHtmlLines(lines: string[]): string {
  if (lines.length <= 1) return lines[0] ?? '';
  return lines.map((line, i) => i === 0 ? line : `<div>${line}</div>`).join('');
}
