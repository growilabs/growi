import { createStore } from 'jotai';

import { attachmentHitsModalAtom } from './attachment-hits-modal';
import { attachmentPreviewFocusAtom } from './attachment-preview-focus';

describe('attachment search screen atoms', () => {
  it('starts with the preview focus unset', () => {
    expect(createStore().get(attachmentPreviewFocusAtom)).toBeNull();
  });

  it('starts with the hits modal closed', () => {
    expect(createStore().get(attachmentHitsModalAtom)).toBeNull();
  });
});
