import type { GetServerSideProps } from 'next';
import dynamic from 'next/dynamic';

import type { NextPageWithLayout } from '../_app.page';
import type { AdminCommonProps } from './_shared';
import {
  createAdminPageLayout,
  getServerSideAdminCommonProps,
} from './_shared';

const AiSettings = dynamic(
  () =>
    // biome-ignore lint/style/noRestrictedImports: no-problem dynamic import
    import('~/features/mastra/client/admin').then((m) => m.AiSettings),
  { ssr: false },
);

const McpSettings = dynamic(
  () =>
    // biome-ignore lint/style/noRestrictedImports: no-problem dynamic import
    import('~/features/mcp-server/client/admin').then((m) => m.McpSettings),
  { ssr: false },
);

type Props = AdminCommonProps;

const AdminAiPage: NextPageWithLayout<Props> = () => (
  <>
    <AiSettings />
    <McpSettings />
  </>
);

AdminAiPage.getLayout = createAdminPageLayout<Props>({
  title: (_p, t) => t('admin:ai_settings.ai_settings'),
  containerFactories: [],
});

export const getServerSideProps: GetServerSideProps = async (context) => {
  return getServerSideAdminCommonProps(context);
};

export default AdminAiPage;
