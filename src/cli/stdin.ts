/**
 * Reads all UTF-8 text from stdin when piped (non-TTY).
 * Returns null if stdin is an interactive TTY.
 */
export async function readStdinIfPiped(): Promise<string | null> {
  if (process.stdin.isTTY) {
    return null;
  }

  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    process.stdin.on('data', (chunk: Buffer | string) => {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
    });
    process.stdin.on('end', () => {
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    process.stdin.on('error', (err) => {
      reject(err);
    });
  });
}
