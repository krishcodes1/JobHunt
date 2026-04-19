import fs from 'node:fs/promises';
import path from 'node:path';

export type SupportedFormat = 'pdf' | 'docx';

export function detectFormat(filePath: string): SupportedFormat | null {
  const ext = path.extname(filePath).toLowerCase();
  if (ext === '.pdf') return 'pdf';
  if (ext === '.docx') return 'docx';
  return null;
}

export async function extractText(filePath: string): Promise<{ format: SupportedFormat; text: string }> {
  const format = detectFormat(filePath);
  if (!format) {
    throw new Error(`Unsupported file format. JobHunt supports PDF and DOCX (got: ${path.extname(filePath) || 'no extension'}).`);
  }
  const buffer = await fs.readFile(filePath);
  if (buffer.length > 2 * 1024 * 1024) {
    throw new Error('File exceeds 2 MB limit. Resumes should be well under that.');
  }

  if (format === 'pdf') {
    const pdfParse = (await import('pdf-parse')).default;
    const res = await pdfParse(buffer);
    const text = (res.text ?? '').trim();
    if (!text) throw new Error('No text found in the PDF. This usually means the PDF is a scanned image. Export a text-based PDF from your source document or save as .docx.');
    return { format, text };
  }

  const mammoth = await import('mammoth');
  const res = await mammoth.extractRawText({ buffer });
  const text = (res.value ?? '').trim();
  if (!text) throw new Error('No text found in the DOCX.');
  return { format, text };
}
