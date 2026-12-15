const PAGE_WIDTH = 595.28;
const PAGE_HEIGHT = 841.89;
const JPEG_START = [0xff, 0xd8, 0xff];

/** Assemble rasterized report pages into a small, self-contained PDF. */
export function pdfPages(images, width, height) {
  if (!Array.isArray(images) || images.length === 0 ||
      !Number.isSafeInteger(width) || width < 1 || !Number.isSafeInteger(height) || height < 1) {
    throw new Error('PDF pages require images and positive integer dimensions');
  }
  for (const image of images) {
    if (!(image instanceof Uint8Array) || image.length < 4 ||
        !JPEG_START.every((byte, index) => image[index] === byte) ||
        image.at(-2) !== 0xff || image.at(-1) !== 0xd9) {
      throw new Error('PDF page images must be complete JPEG byte arrays');
    }
  }

  const encoder = new TextEncoder();
  const chunks = [];
  const offsets = [0];
  let length = 0;
  /** 按编码后的字节数计算偏移量。 */
  const append = value => {
    const bytes = typeof value === 'string' ? encoder.encode(value) : value;
    chunks.push(bytes);
    length += bytes.length;
  };
  /** 记录每个对象的起始位置供交叉引用表使用。 */
  const object = (id, parts) => {
    offsets[id] = length;
    append(`${id} 0 obj\n`);
    for (const part of parts) append(part);
    append('\nendobj\n');
  };

  append('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n');
  const pageIds = images.map((_, index) => 3 + index * 3);
  object(1, ['<< /Type /Catalog /Pages 2 0 R >>']);
  object(2, [`<< /Type /Pages /Kids [${pageIds.map(id => `${id} 0 R`).join(' ')}] /Count ${images.length} >>`]);
  images.forEach((bytes, index) => {
    const pageId = pageIds[index];
    const imageId = pageId + 1;
    const contentId = pageId + 2;
    object(pageId, [`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PAGE_WIDTH} ${PAGE_HEIGHT}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`]);
    object(imageId, [
      `<< /Type /XObject /Subtype /Image /Width ${width} /Height ${height} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${bytes.length} >>\nstream\n`,
      bytes,
      '\nendstream',
    ]);
    const content = `q\n${PAGE_WIDTH} 0 0 ${PAGE_HEIGHT} 0 0 cm\n/Im0 Do\nQ`;
    object(contentId, [`<< /Length ${encoder.encode(content).length} >>\nstream\n${content}\nendstream`]);
  });
  const xref = length;
  append(`xref\n0 ${offsets.length}\n0000000000 65535 f \n`);
  for (let id = 1; id < offsets.length; id++) append(`${String(offsets[id]).padStart(10, '0')} 00000 n \n`);
  append(`trailer\n<< /Size ${offsets.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, { type: 'application/pdf' });
}
