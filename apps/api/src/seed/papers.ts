/** A small, real PDF of one page, so the files in the demo open like any other. Returned as base64. */
export function pdf(lines: string[]): string {
  const page = lines
    .map((line, i) => {
      const text = line.replace(/[\\()]/g, '\\$&');
      return `BT /F1 ${i === 0 ? 16 : 11} Tf 56 ${770 - i * 24} Td (${text}) Tj ET`;
    })
    .join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >> /Contents 4 0 R >>',
    `<< /Length ${page.length} >>\nstream\n${page}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
  ];
  let file = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const offset = file.length;
    file += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const table = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets) file += `${String(offset).padStart(10, '0')} 00000 n \n`;
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${table}\n%%EOF\n`;
  // One byte per character, like the offsets above assume.
  return Buffer.from(file, 'latin1').toString('base64');
}

export const paper = (name: string, lines: string[]) => ({
  name,
  type: 'application/pdf',
  content: pdf(lines),
});
