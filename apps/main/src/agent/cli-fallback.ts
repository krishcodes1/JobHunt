import { spawn } from 'node:child_process';

export function runClaudeCli(prompt: string, timeoutMs = 120_000): Promise<string> {
  return new Promise((resolve, reject) => {
    const p = spawn('claude', ['-p', '--output-format', 'text'], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    let err = '';
    const timer = setTimeout(() => { p.kill(); reject(new Error('claude CLI timeout')); }, timeoutMs);
    p.on('error', e => { clearTimeout(timer); reject(e); });
    p.stdout.on('data', (d: Buffer) => { out += d.toString(); });
    p.stderr.on('data', (d: Buffer) => { err += d.toString(); });
    p.on('close', code => {
      clearTimeout(timer);
      if (code === 0) resolve(out.trim());
      else reject(new Error(`claude CLI exited ${code}: ${err}`));
    });
    p.stdin.write(prompt);
    p.stdin.end();
  });
}
