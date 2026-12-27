import type { JSX } from 'react';
import {
  CodeEditor,
  type CodeEditorProps,
} from '@growi/editor/dist/client/components/CodeEditor';

import { useNextThemes } from '~/stores-universal/use-next-themes';

export type AdminCodeEditorProps = Omit<CodeEditorProps, 'isDarkMode'>;

/**
 * The code editor for the admin customize pages, following the admin
 * light/dark theme.
 */
export const AdminCodeEditor = (props: AdminCodeEditorProps): JSX.Element => {
  const { isDarkMode } = useNextThemes();
  return <CodeEditor {...props} isDarkMode={isDarkMode} />;
};
