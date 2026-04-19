import fs from 'node:fs/promises';
import path from 'node:path';
import { dialog, BrowserWindow } from 'electron';
import { AgentSession } from '../agent/session';
import { parseResume, ParseResumeOutput } from '../agent/tools/parse-resume';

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

export async function pickFile(window?: BrowserWindow): Promise<string | null> {
  const opts: Electron.OpenDialogOptions = {
    title: 'Select your résumé (PDF or DOCX)',
    properties: ['openFile'],
    filters: [
      { name: 'Résumé (PDF or DOCX)', extensions: ['pdf', 'docx'] },
      { name: 'All Files', extensions: ['*'] },
    ],
  };
  const res = window
    ? await dialog.showOpenDialog(window, opts)
    : await dialog.showOpenDialog(opts);
  if (res.canceled || !res.filePaths[0]) return null;
  return res.filePaths[0];
}

export async function importFromFile(
  session: AgentSession,
  opts: { filePath?: string; window?: BrowserWindow }
): Promise<(ParseResumeOutput & { filePath: string }) | null> {
  const filePath = opts.filePath ?? (await pickFile(opts.window));
  if (!filePath) return null;
  const { text } = await extractText(filePath);
  const parsed = await parseResume(session, text);
  return { ...parsed, filePath };
}
