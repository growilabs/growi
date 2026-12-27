// @vitest-environment jsdom
import { useLayoutEffect } from 'react';
import type { EditorView } from '@codemirror/view';
import type { IUserHasId } from '@growi/core/dist/interfaces';
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from '@testing-library/react';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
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
import { mock } from 'vitest-mock-extended';
import * as Y from 'yjs';

import { GlobalCodeMirrorEditorKey } from '../../consts/index.js';
import type { UseCodeMirrorEditor } from '../services/index.js';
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

  /** Take in the updates of the document, as the server does */
  send(message: Uint8Array): void {
    const decoder = decoding.createDecoder(message);
    const isSync = decoding.readVarUint(decoder) === 0;
    if (isSync && decoding.readVarUint(decoder) !== 0) {
      Y.applyUpdate(this.serverDoc, decoding.readVarUint8Array(decoder));
    }
  }

  close(): void {
    this.onclose?.({});
  }

  private receive(syncMessageType: 1 | 2, update: Uint8Array) {
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, 0);
    encoding.writeVarUint(encoder, syncMessageType);
    encoding.writeVarUint8Array(encoder, update);
    const data = new Uint8Array(encoding.toUint8Array(encoder)).buffer;
    act(() => this.onmessage?.({ data }));
  }

  serverText(): string {
    return this.serverDoc.getText('codemirror').toString();
  }

  /** Complete the first sync with the given body */
  sync(body: string): void {
    this.serverDoc.getText('codemirror').insert(0, body);
    this.syncServerDoc();
  }

  /** Complete the first sync with what the server had, after the given edit there */
  syncAfter(earlier: FakeWebSocket, edit: (text: Y.Text) => void): void {
    Y.applyUpdate(this.serverDoc, Y.encodeStateAsUpdate(earlier.serverDoc));
    edit(this.serverDoc.getText('codemirror'));
    this.syncServerDoc();
  }

  private syncServerDoc(): void {
    act(() => this.onopen?.());
    this.receive(1, Y.encodeStateAsUpdate(this.serverDoc));
  }

  /** Someone else types at the beginning */
  typeRemotely(text: string): void {
    const before = Y.encodeStateVector(this.serverDoc);
    this.serverDoc.getText('codemirror').insert(0, text);
    const update = Y.encodeStateAsUpdate(this.serverDoc, before);
    this.receive(2, update);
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
    const onSyncedPageChange = vi.fn<(pageId: string | undefined) => void>();
    let editor: UseCodeMirrorEditor | undefined;
    let view: EditorView | undefined;
    const isToolbarUsable = () =>
      document.querySelector('fieldset:enabled') != null;
    /** Whether the toolbar was usable, for each time the screen was drawn */
    const toolbarHistory: { pageId?: string; isUsable: boolean }[] = [];
    const Probe = (props: { pageId?: string }): null => {
      editor = useCodeMirrorEditorIsolated(GlobalCodeMirrorEditorKey.MAIN).data;
      view = editor?.view;
      useLayoutEffect(() => {
        toolbarHistory.push({
          pageId: props.pageId,
          isUsable: isToolbarUsable(),
        });
      });
      return null;
    };
    const ui = (
      pageId: string | undefined,
      isEditing: boolean,
      user?: IUserHasId,
    ) => (
      <>
        <CodeMirrorEditorMain
          pageId={pageId}
          enableCollaboration={isEditing}
          user={user}
          onSyncedPageChange={onSyncedPageChange}
        />
        <Probe pageId={pageId} />
      </>
    );
    const { rerender, unmount } = render(ui(initialPageId, true));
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
      changeUser: (pageId: string) =>
        rerender(ui(pageId, true, mock<IUserHasId>({ name: 'renamed' }))),
      unmount,
      select: (anchor: number, head = anchor) =>
        act(() => view?.dispatch({ selection: { anchor, head } })),
      selection: () => {
        const main = view?.state.selection.main;
        return [main?.anchor, main?.head];
      },
      initDoc: (text: string) => act(() => editor?.initDoc(text)),
      isToolbarUsable,
      wasToolbarUsable: (pageId: string) =>
        toolbarHistory.some((h) => h.pageId === pageId && h.isUsable),
      pressEnter: () => act(() => fireEvent.keyDown(content(), ENTER)),
      text: () => view?.state.doc.toString(),
      isLocked: () => content().getAttribute('aria-readonly') === 'true',
      syncedPage: () => onSyncedPageChange.mock.lastCall?.[0],
    };
  };
  const ENTER = { key: 'Enter', keyCode: 13 };

  it('keeps what is pressed before the sync out of the document', async () => {
    const pageId = newPageId();
    const editor = await setup(pageId);
    const connection = await editor.connection();
    expect(editor.isLocked()).toBe(true);
    expect(editor.syncedPage()).toBeUndefined();

    editor.pressEnter();
    connection.sync('body');

    expect(editor.text()).toBe('body');
    expect(connection.serverText()).toBe('body');
    expect(editor.isLocked()).toBe(false);
    expect(editor.syncedPage()).toBe(pageId);
  });

  it('exchanges edits with the others from the sync on', async () => {
    const editor = await setup(newPageId());
    const connection = await editor.connection();
    connection.sync('body');

    connection.typeRemotely('remote ');
    expect(editor.text()).toBe('remote body');

    editor.pressEnter();
    expect(editor.text()).toContain('\n');
    expect(connection.serverText()).toBe(editor.text());
  });

  it('stays unlocked when the connection drops afterwards', async () => {
    const pageId = newPageId();
    const editor = await setup(pageId);
    const connection = await editor.connection();
    connection.sync('body');

    act(() => connection.close());

    expect(editor.isLocked()).toBe(false);
    expect(editor.syncedPage()).toBe(pageId);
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
    expect(editor.syncedPage()).toBeUndefined();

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
    expect(editor.syncedPage()).toBeUndefined();
  });

  describe('when the page is opened again', () => {
    const setupEarlierVisit = async (body: string) => {
      const pageId = newPageId();
      const editor = await setup(pageId);
      const earlier = await editor.connection();
      earlier.sync(body);
      editor.show(pageId, false);
      editor.show(pageId);
      return { editor, earlier, connection: await editor.connection(2) };
    };

    it.each([
      ['a caret', [6, 6]],
      ['a selection', [6, 11]],
      ['a selection made backwards', [11, 6]],
    ])('keeps %s on the same text at the sync', async (_name, [a, h]) => {
      const { editor, earlier, connection } =
        await setupEarlierVisit('first second third');
      editor.select(a, h);

      connection.syncAfter(earlier, (text) => {
        text.insert(18, ' last');
        text.delete(0, 5);
        text.insert(0, 'new ones');
      });

      expect(editor.text()).toBe('new ones second third last');
      expect(editor.selection()).toEqual([a + 3, h + 3]);
    });

    it('shares the same text with the others after the sync', async () => {
      const { editor, earlier, connection } =
        await setupEarlierVisit('first second third');
      connection.syncAfter(earlier, (text) => {
        text.insert(18, ' last');
        text.delete(6, 7);
        text.insert(0, '- ');
      });

      editor.select(8);
      editor.pressEnter();

      expect(editor.text()).toBe('- first \n- third last');
      expect(connection.serverText()).toBe(editor.text());
    });
  });

  it('takes no text from the outside until the sync', async () => {
    const editor = await setup(newPageId());
    const connection = await editor.connection();

    editor.initDoc('from outside');
    expect(editor.text()).toBe('');
    connection.sync('body');
    expect(editor.text()).toBe('body');

    editor.initDoc('from outside');
    expect(connection.serverText()).toBe('from outside');
  });

  it('leaves the document alone when a text is put in while in the view', async () => {
    const pageId = newPageId();
    const editor = await setup(pageId);
    const earlier = await editor.connection();
    earlier.sync('body');

    editor.show(pageId, false);
    expect(editor.text()).toBe('');
    editor.initDoc('from outside');
    editor.show(pageId);

    const connection = await editor.connection(2);
    connection.syncAfter(earlier, (text) => text.insert(4, ' text'));
    expect(editor.text()).toBe('body text');
  });

  it('keeps the text and the caret when it has to connect anew', async () => {
    const pageId = newPageId();
    const editor = await setup(pageId);
    const earlier = await editor.connection();
    earlier.sync('body');
    editor.select(2);

    editor.changeUser(pageId);
    const connection = await editor.connection(2);
    expect(editor.isLocked()).toBe(true);
    expect(editor.syncedPage()).toBeUndefined();
    expect(editor.text()).toBe('body');

    connection.syncAfter(earlier, (text) => text.insert(0, 'my '));
    expect(editor.text()).toBe('my body');
    expect(editor.selection()).toEqual([5, 5]);
    connection.typeRemotely('oh ');
    expect(editor.text()).toBe('oh my body');
  });

  it('never offers the toolbar before the sync of the page moved on to', async () => {
    const editor = await setup(newPageId());
    (await editor.connection()).sync('first');

    const next = newPageId();
    editor.show(next);
    const connection = await editor.connection(2);
    expect(editor.wasToolbarUsable(next)).toBe(false);

    connection.sync('second');
    expect(editor.isToolbarUsable()).toBe(true);
  });

  it.each([
    'going back to the view',
    'closing the editor',
  ])('is not synced any more after %s', async (action) => {
    const pageId = newPageId();
    const editor = await setup(pageId);
    const connection = await editor.connection();
    connection.sync('body');
    expect(editor.syncedPage()).toBe(pageId);

    if (action === 'closing the editor') {
      editor.unmount();
    } else {
      editor.show(pageId, false);
    }

    expect(editor.syncedPage()).toBeUndefined();
    expect(connection.serverText()).toBe('body');
  });

  it('is not locked without a page, which has no connection to wait for', async () => {
    const editor = await setup(undefined);

    expect(editor.isLocked()).toBe(false);
  });
});
