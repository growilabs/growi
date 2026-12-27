import type { Logger } from '@tsed/logger';
import type { HTTPRequest, Page } from 'puppeteer';
import { Cluster } from 'puppeteer-cluster';
import { mock } from 'vitest-mock-extended';

import PdfConvertService from './pdf-convert.js';

vi.mock('puppeteer-cluster', () => ({
  Cluster: { launch: vi.fn(), CONCURRENCY_CONTEXT: 2 },
}));

describe('PdfConvertService', () => {
  const allowedRoot = '/tmp/page-bulk-export/html/job';
  const pageInfo = { htmlFilePath: `${allowedRoot}/page.html`, allowedRoot };

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe('converting a page to PDF', () => {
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

  describe('requests made by the page being converted', () => {
    /** Start the service and return the conversion task it gives the cluster. */
    const startService = async () => {
      vi.stubEnv('SKIP_PUPPETEER_INIT', '');
      const cluster = mock<Cluster>();
      vi.mocked(Cluster.launch).mockResolvedValue(cluster);
      const logger = mock<Logger>();

      await new PdfConvertService(logger).$onInit();

      const convert = cluster.task.mock.calls[0][0];
      return { convert, logger };
    };

    /** A page that makes a request to each of `urls` while it loads. */
    const pageRequesting = (urls: string[]) => {
      const page = mock<Page>();
      const requests = urls.map((url) => {
        const request = mock<HTTPRequest>();
        request.url.mockReturnValue(url);
        request.continue.mockResolvedValue();
        request.abort.mockResolvedValue();
        return request;
      });

      let onRequest: ((request: HTTPRequest) => void) | undefined;
      page.on.mockImplementation((event, handler) => {
        if (event === 'request') {
          // WHY: Page.on is generic over the event name, so the handler type
          // is not narrowed by the check above.
          onRequest = handler as (request: HTTPRequest) => void;
        }
        return page;
      });
      page.goto.mockImplementation(() => {
        for (const request of requests) {
          onRequest?.(request);
        }
        return Promise.resolve(null);
      });
      page.pdf.mockResolvedValue(new Uint8Array());

      return { page, requests };
    };

    const run = (
      convert: Awaited<ReturnType<typeof startService>>['convert'],
      page: Page,
    ) => convert({ page, data: pageInfo, worker: { id: 0 } });

    it('turns request interception on before the page is loaded', async () => {
      const { convert } = await startService();
      const { page } = pageRequesting([]);

      await run(convert, page);

      expect(page.setRequestInterception).toHaveBeenCalledWith(true);
      expect(
        page.setRequestInterception.mock.invocationCallOrder[0],
      ).toBeLessThan(page.goto.mock.invocationCallOrder[0]);
    });

    it("lets through a request for one of the job's own files", async () => {
      const { convert } = await startService();
      const { page, requests } = pageRequesting([
        `file://${allowedRoot}/_bulk-export.css`,
      ]);

      await run(convert, page);

      expect(requests[0].continue).toHaveBeenCalledTimes(1);
      expect(requests[0].abort).not.toHaveBeenCalled();
    });

    it.each([
      'file:///tmp/page-bulk-export/outside-the-job.txt',
      'http://internal.example/status',
    ])('aborts a request for %s', async (url) => {
      const { convert } = await startService();
      const { page, requests } = pageRequesting([url]);

      await run(convert, page);

      expect(requests[0].abort).toHaveBeenCalledTimes(1);
      expect(requests[0].continue).not.toHaveBeenCalled();
    });

    it('logs how many requests were blocked even when the conversion fails', async () => {
      const { convert, logger } = await startService();
      const { page } = pageRequesting([
        'http://internal.example/a',
        'http://internal.example/b',
      ]);
      page.pdf.mockRejectedValue(new Error('printing failed'));

      await expect(run(convert, page)).rejects.toThrow('printing failed');

      expect(logger.warn).toHaveBeenCalledWith(
        expect.stringContaining('Blocked 2 request(s)'),
      );
    });
  });
});
