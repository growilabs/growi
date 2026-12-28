/**
 * Thrown by `ExportService.export()` when another export is still running: the request
 * was refused before any export work started.
 */
export class ExportAlreadyRunningError extends Error {
  constructor() {
    super('There is an exporting process running.');
    this.name = 'ExportAlreadyRunningError';
  }
}
