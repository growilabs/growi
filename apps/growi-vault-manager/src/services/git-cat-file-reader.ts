/**
 * Reads git objects through one long-lived `git cat-file --batch` child per
 * reader, so a read never loads a whole pack into this process (see
 * design.md, VaultRepoStorage, and research.md Decision X).
 */

import { type ChildProcessWithoutNullStreams, spawn } from 'node:child_process';

export interface GitObject {
  readonly type: string;
  readonly content: Buffer;
}

export interface GitCatFileReader {
  read(oid: string): Promise<GitObject>;
  /**
   * Hands later reads to a new child and lets the current one exit once it
   * has answered the reads already sent. Call after a gc (a running child
   * keeps the packs it replaced mapped) and on shutdown.
   */
  release(): void;
}

export class GitObjectNotFoundError extends Error {
  constructor(oid: string) {
    super(`Could not find ${oid}.`);
    this.name = 'GitObjectNotFoundError';
  }
}

// Keeps cat-file's own memory small; measured in research.md Decision X.
const CAT_FILE_CONFIG = [
  '-c',
  'core.deltaBaseCacheLimit=8m',
  '-c',
  'core.packedGitLimit=32m',
  '-c',
  'core.packedGitWindowSize=4m',
];

const OID_PATTERN = /^[0-9a-f]{40}$/;

/** A read that is waiting for its answer. Retried once if its child dies. */
interface PendingRead {
  readonly oid: string;
  readonly retried: boolean;
  readonly resolve: (object: GitObject) => void;
  readonly reject: (err: Error) => void;
}

interface Session {
  readonly child: ChildProcessWithoutNullStreams;
  /** Reads in the order they were written to the child's stdin. */
  readonly queue: PendingRead[];
  buffer: Buffer;
  /** Chunks not yet joined to `buffer`; joined once `need` bytes are there. */
  pending: Buffer[];
  pendingLength: number;
  /** Bytes `buffer` must hold before the head read can progress (0: any). */
  need: number;
  stderr: string;
  ended: boolean;
}

export function createGitCatFileReader(gitDir: string): GitCatFileReader {
  let current: Session | null = null;

  function startSession(): Session {
    const child = spawn(
      'git',
      [...CAT_FILE_CONFIG, '--git-dir', gitDir, 'cat-file', '--batch'],
      { stdio: ['pipe', 'pipe', 'pipe'] },
    );
    const session: Session = {
      child,
      queue: [],
      buffer: Buffer.alloc(0),
      pending: [],
      pendingLength: 0,
      need: 0,
      stderr: '',
      ended: false,
    };

    // A large answer arrives in many chunks; joining them once, when it is
    // complete, keeps the copying linear in its size.
    child.stdout.on('data', (chunk: Buffer) => {
      session.pending.push(chunk);
      session.pendingLength += chunk.length;
      if (session.buffer.length + session.pendingLength < session.need) return;
      session.buffer =
        session.buffer.length === 0 && session.pending.length === 1
          ? chunk
          : Buffer.concat([session.buffer, ...session.pending]);
      session.pending = [];
      session.pendingLength = 0;
      drain(session);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      session.stderr = (session.stderr + chunk.toString('utf8')).slice(-1000);
    });
    // A write after the child died fails with EPIPE; 'close' reports the death.
    child.stdin.on('error', () => {});
    child.on('error', (err) => endSession(session, err));
    // 'close' (not 'exit'): answers still in the pipe have been read by then.
    child.on('close', (code, signal) =>
      endSession(
        session,
        new Error(
          `git cat-file exited (${code ?? signal})${session.stderr === '' ? '' : `: ${session.stderr.trim()}`}`,
        ),
      ),
    );

    // An idle reader must not keep the process alive.
    child.unref();
    for (const stream of [child.stdin, child.stdout, child.stderr]) {
      (stream as unknown as { unref?: () => void }).unref?.();
    }
    return session;
  }

  /** Settles every read whose full answer is in the buffer. */
  function drain(session: Session): void {
    for (;;) {
      const head = session.queue[0];
      if (session.ended || head == null) return;
      const newline = session.buffer.indexOf(0x0a);
      if (newline === -1) {
        session.need = 0;
        return;
      }

      const header = session.buffer.toString('latin1', 0, newline);
      const [oid, type, size] = header.split(' ');
      // Out of step with the reads sent: no later answer can be trusted.
      if (
        oid !== head.oid ||
        (type !== 'missing' && !/^\d+$/.test(size ?? ''))
      ) {
        endSession(
          session,
          new Error(
            `git cat-file answered ${JSON.stringify(header)} for ${head.oid}`,
          ),
        );
        session.child.kill();
        return;
      }
      if (type === 'missing') {
        session.buffer = session.buffer.subarray(newline + 1);
        session.queue.shift();
        head.reject(new GitObjectNotFoundError(head.oid));
        continue;
      }

      const start = newline + 1;
      const end = start + Number(size);
      // The content is followed by one LF.
      if (session.buffer.length < end + 1) {
        session.need = end + 1;
        // Only this answer's start remains: do not pin the joined buffer.
        session.buffer = Buffer.from(session.buffer);
        return;
      }
      session.need = 0;
      // Copied so the result does not pin the (possibly larger) read buffer.
      const content = Buffer.from(session.buffer.subarray(start, end));
      session.buffer = session.buffer.subarray(end + 1);
      session.queue.shift();
      head.resolve({ type, content });
    }
  }

  function endSession(session: Session, err: Error): void {
    if (session.ended) return;
    session.ended = true;
    if (current === session) {
      current = null;
    }
    const pending = session.queue.splice(0);
    for (const read of pending) {
      if (read.retried) {
        read.reject(err);
      } else {
        send({ ...read, retried: true });
      }
    }
  }

  function send(read: PendingRead): void {
    if (current == null) {
      current = startSession();
    }
    current.queue.push(read);
    current.child.stdin.write(`${read.oid}\n`);
  }

  return {
    read(oid: string): Promise<GitObject> {
      if (!OID_PATTERN.test(oid)) {
        return Promise.reject(
          new Error(`Not a full object id: ${JSON.stringify(oid)}`),
        );
      }
      return new Promise((resolve, reject) => {
        send({ oid, retried: false, resolve, reject });
      });
    },

    release(): void {
      if (current == null) return;
      // EOF on stdin: the child answers what it has read, then exits.
      current.child.stdin.end();
      current = null;
    },
  };
}
