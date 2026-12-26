import mongoose from 'mongoose';

import { AuditlogEsWritePause } from './auditlog-es-write-pause';

describe('AuditlogEsWritePause', () => {
  afterEach(async () => {
    await mongoose.connection
      .collection('auditlogeswritepauses')
      .deleteMany({});
  });

  it('is not paused before any pause is set', async () => {
    expect(await AuditlogEsWritePause.isPaused()).toBe(false);
  });

  it('is paused once a pause is set', async () => {
    await AuditlogEsWritePause.pause();

    expect(await AuditlogEsWritePause.isPaused()).toBe(true);
  });

  it('is no longer paused once released', async () => {
    await AuditlogEsWritePause.pause();
    await AuditlogEsWritePause.release();

    expect(await AuditlogEsWritePause.isPaused()).toBe(false);
  });

  // Before the TTL monitor has deleted the document.
  it('is no longer paused once the pause has expired', async () => {
    await AuditlogEsWritePause.pause(-1000);

    expect(await AuditlogEsWritePause.isPaused()).toBe(false);
  });

  it('keeps a single pause when paused twice', async () => {
    await AuditlogEsWritePause.pause();
    await AuditlogEsWritePause.pause();
    await AuditlogEsWritePause.release();

    expect(await AuditlogEsWritePause.isPaused()).toBe(false);
  });
});
