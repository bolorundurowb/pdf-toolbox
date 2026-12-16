/**
 * Builds the small, dependency-free fixtures the UI checks use. Run once and
 * commit the outputs:
 *
 *   node e2e/fixtures/generate-fixtures.mjs
 */
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));

function pdf(pages, form = false) {
  const objects = [];
  const pageIds = pages.map((_, i) => 4 + i * 2);
  const fontId = 3;
  objects[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objects[2] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objects[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>';
  pages.forEach((text, i) => {
    const pageId = 4 + i * 2;
    const contentId = pageId + 1;
    const stream = `BT /F1 24 Tf 72 760 Td (${text}) Tj ET\nBT /F1 12 Tf 72 730 Td (Local PDF fixture - page ${i + 1}) Tj ET`;
    objects[pageId] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${fontId} 0 R >> >> /Contents ${contentId} 0 R >>`;
    objects[contentId] = `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`;
  });

  if (form) {
    const pageId = pageIds[0];
    const firstField = objects.length;
    const widgets = [
      '/FT /Tx /T (Full name) /Rect [72 665 270 689] /V ()',
      '/FT /Btn /T (Agreed) /Rect [72 625 90 643] /V /Off /AS /Off',
      '/FT /Ch /Ff 131072 /T (Region) /Rect [72 581 220 605] /Opt [(North) (South)] /V (North)',
    ];
    const ids = widgets.map((_, index) => `${firstField + index} 0 R`).join(' ');
    const formId = firstField + widgets.length;
    const on = formId + 1;
    const off = formId + 2;
    const appearances = ` /AP << /N << /Yes ${on} 0 R /Off ${off} 0 R >> >>`;
    widgets.forEach((widget, index) => {
      objects.push(`<< /Type /Annot /Subtype /Widget /F 4 /P ${pageId} 0 R ${widget}${index === 1 ? appearances : ''} >>`);
    });
    objects.push(`<< /Fields [${ids}] /DA (/F1 12 Tf 0 g) /DR << /Font << /F1 ${fontId} 0 R >> >> >>`);
    for (const stream of ['2 9 m 7 4 l 16 15 l S', '']) {
      objects.push(`<< /Type /XObject /Subtype /Form /BBox [0 0 18 18] /Resources << >> /Length ${stream.length} >>\nstream\n${stream}\nendstream`);
    }
    objects[1] = objects[1].replace(/ >>$/, ` /AcroForm ${formId} 0 R >>`);
    objects[pageId] = objects[pageId].replace(/ >>$/, ` /Annots [${ids}] >>`);
    objects[pageIds[1]] = objects[pageIds[1]].replace(/ >>$/, ' /Rotate 90 /CropBox [40 70 550 800] >>');
  }

  let out = '%PDF-1.4\n';
  const offsets = [0];
  for (let i = 1; i < objects.length; i++) {
    if (!objects[i]) continue;
    offsets[i] = Buffer.byteLength(out);
    out += `${i} 0 obj\n${objects[i]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(out);
  out += `xref\n0 ${objects.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objects.length; i++) {
    out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  out += `trailer\n<< /Size ${objects.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(out);
}

function png(width, height, [r, g, b]) {
  const chunk = (type, data) => {
    const length = Buffer.alloc(4);
    length.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([length, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const row = Buffer.alloc(1 + width * 3);
  for (let x = 0; x < width; x++) {
    row[1 + x * 3] = r;
    row[2 + x * 3] = g;
    row[3 + x * 3] = b;
  }
  const raw = Buffer.concat(Array.from({ length: height }, () => row));
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let i = 0; i < 8; i++) crc = (crc >>> 1) ^ (0xedb88320 & -(crc & 1));
  }
  return (crc ^ 0xffffffff) >>> 0;
}

writeFileSync(join(here, 'report.pdf'), pdf([
  'Quarterly Report',
  'Revenue grew by twelve percent this quarter across all regions, with the strongest gains in the north.',
  'Operations',
  'The team shipped four releases and reduced average processing time by a third.',
]));
writeFileSync(join(here, 'notes.pdf'), pdf([
  'Meeting notes',
  'Attendees agreed to revisit the schedule in two weeks.',
]));
writeFileSync(join(here, 'fill-form.pdf'), pdf(['Fillable form', 'Rotated and cropped page'], true));
writeFileSync(join(here, 'scan.png'), png(480, 320, [30, 90, 160]));
writeFileSync(join(here, 'photo.png'), png(320, 480, [20, 140, 120]));
console.log('fixtures written to', here);
