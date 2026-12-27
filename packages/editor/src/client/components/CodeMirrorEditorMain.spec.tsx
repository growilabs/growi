// @vitest-environment jsdom
import type { EditorView } from '@codemirror/view';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react';
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import * as Y from 'yjs';

import { GlobalCodeMirrorEditorKey } from '../../consts/index.js';
import { useCodeMirrorEditorIsolated } from '../stores/codemirror-editor.js';
import { CodeMirrorEditorMain } from './CodeMirrorEditorMain.js';

vi.mock('react-i18next', () => ({
  useTranslation: () => ({ t: (key: string): string => key }),
}));

/** The network under the real WebsocketProvider, and the server behind it */
class FakeWebSocket {
  static opened: FakeWebSocket[] = [];

  onopen?: () => void;
  onmessage?: (event: { data: ArrayBuffer }) => void;
  onclose?: (event: unknown) => void;
  readonly serverDoc = new Y.Doc();

  constructor(readonly url: string) {
    FakeWebSocket.opened.push(this);
  }

  send(): void {}

  close(): void {
    this.onclose?.({});
  }

  private receive(...message: number[]) {
    act(() => this.onmessage?.({ data: new Uint8Array(message).buffer }));
  }

  /** Complete the first sync with the given body */
  sync(body: string): void {
    this.serverDoc.getText('codemirror').insert(0, body);
    const update = Y.encodeStateAsUpdate(this.serverDoc);
    act(() => this.onopen?.());
    this.receive(0, 1, update.length, ...update);
  }

  /** Someone else types at the beginning */
  typeRemotely(text: string): void {
    const before = Y.encodeStateVector(this.serverDoc);
    this.serverDoc.getText('codemirror').insert(0, text);
    const update = Y.encodeStateAsUpdate(this.serverDoc, before);
    this.receive(0, 2, update.length, ...update);
  }
}

const originalGetClientRects = Range.prototype.getClientRects;
beforeAll(() => {
  // jsdom lacks the layout and CSS APIs which CodeMirror and the toolbar use
  Range.prototype.getClientRects = (): DOMRectList =>
    document.createElement('div').getClientRects();
  vi.stubGlobal('CSS', {
    escape: (value: string): string =>
      value.replace(/[^a-zA-Z0-9_-]/g, (c) => `\\${c}`),
  });
  vi.stubGlobal('WebSocket', FakeWebSocket);
});
afterAll(() => {
  Range.prototype.getClientRects = originalGetClientRects;
  vi.unstubAllGlobals();
});
beforeEach(() => {
  FakeWebSocket.opened = [];
});
afterEach(() => {
  cleanup();
});

describe('CodeMirrorEditorMain: the first sync', () => {
  let pageSeq = 0;
  const newPageId = () => `page-${pageSeq++}`;

  const setup = async (initialPageId: string | undefined) => {
    const onInitialSyncChange = vi.fn<(hasSynced: boolean) => void>();
    let view: EditorView | undefined;
    const Probe = (): null => {
      view = useCodeMirrorEditorIsolated(GlobalCodeMirrorEditorKey.MAIN).data
        ?.view;
      return null;
    };
    const ui = (pageId: string | undefined, isEditing: boolean) => (
      <>
        <CodeMirrorEditorMain
          pageId={pageId}
          enableCollaboration={isEditing}
          onInitialSyncChange={onInitialSyncChange}
        />
        <Probe />
      </>
    );
    const { rerender } = render(ui(initialPageId, true));
    await waitFor(() => expect(view).toBeDefined());

    const content = () => (view as EditorView).contentDOM;
    return {
      /** The connection opened for the page, once there are `count` in total */
      connection: async (count = 1) => {
        await waitFor(() => expect(FakeWebSocket.opened).toHaveLength(count));
        return FakeWebSocket.opened[count - 1];
      },
      show: (pageId: string | undefined, isEditing = true) =>
        rerender(ui(pageId, isEditing)),
      pressEnter: () => act(() => fireEvent.keyDown(content(), ENTER)),
      text: () => view?.state.doc.toString(),
      isLocked: () => content().getAttribute('aria-readonly') === 'true',
      hasSynced: () => onInitialSyncChange.mock.lastCall?.[0],
    };
  };
  const ENTER = { key: 'Enter', keyCode: 13 };

  it('keeps what is pressed before the sync out of the document', async () => {
    const editor = await setup(newPageId());
    const connection = await editor.connection();
    expect(editor.isLocked()).toBe(true);
    expect(editor.hasSynced()).toBe(false);

    editor.pressEnter();
    connection.sync('body');

    expect(editor.text()).toBe('body');
    expect(editor.isLocked()).toBe(false);
    expect(editor.hasSynced()).toBe(true);
  });

  it('exchanges edits with the others from the sync on', async () => {
    const editor = await setup(newPageId());
    const connection = await editor.connection();
    connection.sync('body');

    connection.typeRemotely('remote ');
    expect(editor.text()).toBe('remote body');

    editor.pressEnter();
    expect(editor.text()).toContain('\n');
  });

  it('stays unlocked when the connection drops afterwards', async () => {
    const editor = await setup(newPageId());
    const connection = await editor.connection();
    connection.sync('body');

    act(() => connection.close());

    expect(editor.isLocked()).toBe(false);
    expect(editor.hasSynced()).toBe(true);
  });

  it('shows the text of the earlier visit, locked, when the page is opened again', async () => {
    const pageId = newPageId();
    const editor = await setup(pageId);
    (await editor.connection()).sync('earlier');

    editor.show(pageId, false);
    editor.show(pageId);
    const connection = await editor.connection(2);

    expect(editor.text()).toBe('earlier');
    expect(editor.isLocked()).toBe(true);
    expect(editor.hasSynced()).toBe(false);

    editor.pressEnter();
    connection.sync('');
    expect(editor.text()).toBe('earlier');
    expect(editor.isLocked()).toBe(false);
  });

  it('waits again when moving on to a page visited before', async () => {
    const visited = newPageId();
    const editor = await setup(visited);
    (await editor.connection()).sync('visited');
    const other = newPageId();
    editor.show(other);
    (await editor.connection(2)).sync('other');
    expect(editor.text()).toBe('other');

    editor.show(visited);
    await editor.connection(3);

    expect(editor.text()).toBe('visited');
    expect(editor.isLocked()).toBe(true);
    expect(editor.hasSynced()).toBe(false);
  });

  it('is not locked without a page, which has no connection to wait for', async () => {
    const editor = await setup(undefined);

    expect(editor.isLocked()).toBe(false);
  });
});
