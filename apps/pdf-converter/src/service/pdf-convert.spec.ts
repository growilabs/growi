import type { Logger } from '@tsed/logger';
import type { Cluster } from 'puppeteer-cluster';
import { mock } from 'vitest-mock-extended';

import PdfConvertService from './pdf-convert';

describe('PdfConvertService', () => {
  describe('converting a page to PDF', () => {
    const pageInfo = {
      htmlFilePath: '/tmp/page-bulk-export/html/job/page.html',
      allowedRoot: '/tmp/page-bulk-export/html/job',
    };
    const pdf = Buffer.from('pdf');

    const setup = () => {
      const cluster = mock<Cluster>();
      const service = new PdfConvertService(mock<Logger>());
      service['puppeteerCluster'] = cluster;
      return { service, cluster };
    };

    it('returns the PDF when a later attempt succeeds after failures', async () => {
      const { service, cluster } = setup();
      cluster.execute
        .mockRejectedValueOnce(new Error('page crashed'))
        .mockRejectedValueOnce(new Error('navigation timeout'))
        .mockResolvedValue(pdf);

      await expect(service['convertHtmlToPdf'](pageInfo)).resolves.toBe(pdf);
      expect(cluster.execute).toHaveBeenCalledTimes(3);
    });

    it('fails with the last error once the retry limit is used up', async () => {
      const { service, cluster } = setup();
      cluster.execute.mockRejectedValue(new Error('page crashed'));

      await expect(service['convertHtmlToPdf'](pageInfo)).rejects.toThrow(
        'page crashed',
      );
      // the first attempt plus convertRetryLimit (5) retries
      expect(cluster.execute).toHaveBeenCalledTimes(6);
    });
  });
});
