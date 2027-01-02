/**
 * clamd-client.ts
 * ---------------------------------------------------------------------------
 * A small client for ClamAV's "clamd" scanner, written with Node's built-in networking (no extra
 * package). It uses clamd's INSTREAM command:
 *
 *    client:  zINSTREAM\0
 *    client:  [4-byte length][data] ... [4-byte length][data]   (the file, in chunks)
 *    client:  [0,0,0,0]                                         (end of file)
 *    clamd:   stream: OK\0                    -> clean
 *             stream: <Virus.Name> FOUND\0    -> infected
 *             ... ERROR\0                     -> a problem (for example the file is larger than
 *                                                clamd's StreamMaxLength, or the scanner is busy)
 *
 * Files are sent in 64 KB pieces and the socket's back-pressure is respected, so even a large video
 * read from disk is streamed without being loaded into memory.
 *
 * Everything that is not a clear "OK" or "FOUND" is reported as ERROR, never as clean: a scanner
 * problem must never look like a clean file.
 */
import { createReadStream } from 'node:fs';
import { createConnection, Socket } from 'node:net';

export type ClamdVerdict =
  | { kind: 'CLEAN' }
  | { kind: 'INFECTED'; signature: string }
  | { kind: 'ERROR'; reason: string };

export interface ClamdOptions {
  host: string;
  port: number;
  /** The whole scan (connect, send, answer) must finish within this many milliseconds. */
  timeoutMs: number;
}

export type ChunkSource = AsyncIterable<Buffer | Uint8Array>;

const CHUNK_BYTES = 64 * 1024;

/** Reads clamd's answer ("stream: OK", "stream: Eicar-Test-Signature FOUND", "... ERROR"). */
export function parseClamdReply(raw: string): ClamdVerdict {
  const reply = raw.replace(/\0/g, '').trim();
  if (/^stream:\s*OK$/i.test(reply)) return { kind: 'CLEAN' };

  const found = /^stream:\s*(.+?)\s+FOUND$/i.exec(reply);
  if (found) return { kind: 'INFECTED', signature: found[1].slice(0, 100) };

  if (/ERROR$/i.test(reply)) return { kind: 'ERROR', reason: reply.slice(0, 200) };
  return { kind: 'ERROR', reason: `unexpected reply from the scanner: ${reply.slice(0, 120) || '(empty)'}` };
}

/** A buffer cut into 64 KB pieces. */
export async function* chunksOfBuffer(buffer: Buffer): AsyncGenerator<Buffer> {
  for (let start = 0; start < buffer.length; start += CHUNK_BYTES) yield buffer.subarray(start, start + CHUNK_BYTES);
}

/**
 * A file on disk read in 64 KB pieces.
 *
 * The file is opened only when the first piece is asked for, and ALWAYS closed afterwards - also when
 * the scan stops early (the scanner is down, too slow, or answers before the end). Opening it eagerly
 * would leave a stream nobody reads or closes, which could crash the server with an unhandled error
 * once the caller deletes the temporary file.
 */
export async function* chunksOfFile(path: string): AsyncGenerator<Buffer> {
  const stream = createReadStream(path, { highWaterMark: CHUNK_BYTES });
  try {
    for await (const piece of stream) yield piece as Buffer;
  } finally {
    stream.destroy();
  }
}

/** Sends the chunks to clamd and returns its verdict. Never throws: every problem is an ERROR verdict. */
export function scanWithClamd(chunks: ChunkSource, options: ClamdOptions): Promise<ClamdVerdict> {
  return new Promise<ClamdVerdict>((resolve) => {
    let settled = false;
    let reply = '';
    const socket: Socket = createConnection({ host: options.host, port: options.port });

    const finish = (verdict: ClamdVerdict): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(verdict);
    };
    /** What clamd already said, if anything (it may answer, then close while we are still sending). */
    const saidSoFar = (): ClamdVerdict | null => (reply.replace(/\0/g, '').trim() !== '' ? parseClamdReply(reply) : null);

    const timer = setTimeout(() => finish({ kind: 'ERROR', reason: 'the scanner did not answer in time' }), options.timeoutMs);

    socket.on('error', (error: NodeJS.ErrnoException) =>
      finish(saidSoFar() ?? { kind: 'ERROR', reason: `could not talk to the scanner (${error.code ?? error.message})` }),
    );
    socket.on('data', (data) => {
      reply += data.toString('utf8');
      if (reply.includes('\0')) finish(parseClamdReply(reply));
    });
    socket.on('close', () => finish(saidSoFar() ?? { kind: 'ERROR', reason: 'the scanner closed the connection without an answer' }));

    /** Waits until the socket can take more data (or has closed). */
    const waitForDrain = () =>
      new Promise<void>((done) => {
        const release = () => {
          socket.off('drain', release);
          socket.off('close', release);
          socket.off('error', release);
          done();
        };
        socket.once('drain', release);
        socket.once('close', release);
        socket.once('error', release);
      });

    socket.on('connect', () => {
      void (async () => {
        try {
          socket.write('zINSTREAM\0');
          for await (const piece of chunks) {
            if (settled) return;
            const data = Buffer.from(piece);
            for (let at = 0; at < data.length; at += CHUNK_BYTES) {
              const part = data.subarray(at, at + CHUNK_BYTES);
              const header = Buffer.alloc(4);
              header.writeUInt32BE(part.length, 0);
              if (!socket.write(Buffer.concat([header, part]))) await waitForDrain();
              if (settled) return;
            }
          }
          if (!settled) socket.write(Buffer.alloc(4)); // length 0 = end of the file
        } catch (error) {
          finish({ kind: 'ERROR', reason: `could not send the file to the scanner (${error instanceof Error ? error.message : String(error)})` });
        }
      })();
    });
  });
}

/** Asks clamd whether it is alive ("PING" -> "PONG"). */
export function pingClamd(options: ClamdOptions): Promise<boolean> {
  return new Promise<boolean>((resolve) => {
    let settled = false;
    let reply = '';
    const socket = createConnection({ host: options.host, port: options.port });
    const finish = (alive: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      resolve(alive);
    };
    const timer = setTimeout(() => finish(false), Math.min(options.timeoutMs, 5000));
    socket.on('error', () => finish(false));
    socket.on('close', () => finish(/PONG/.test(reply)));
    socket.on('connect', () => socket.write('zPING\0'));
    socket.on('data', (data) => {
      reply += data.toString('utf8');
      if (reply.includes('\0')) finish(/PONG/.test(reply));
    });
  });
}
