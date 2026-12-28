// @vitest-environment happy-dom

import { createPreviewMarkerReader } from './preview-marker-reader';

const ROOT_TOP = 40;
const SCROLL_TOP = 200;

interface MarkerSpec {
  readonly line: string;
  /** Top in root scroll coordinates; null for an element without a box. */
  readonly top: number | null;
}

const rectListAt = (top: number | null): DOMRectList => {
  const rects =
    top == null ? [] : [new DOMRect(0, top + ROOT_TOP - SCROLL_TOP, 100, 10)];
  return Object.assign(rects, {
    item: (index: number) => rects[index] ?? null,
  });
};

const createMarker = ({ line, top }: MarkerSpec): HTMLElement => {
  const el = document.createElement('p');
  el.className = 'has-data-line';
  el.setAttribute('data-line', line);
  vi.spyOn(el, 'getClientRects').mockReturnValue(rectListAt(top));
  return el;
};

const createBody = (specs: readonly MarkerSpec[]) => {
  const body = document.createElement('div');
  const markers = specs.map(createMarker);
  body.append(...markers);
  const size = { width: 600, height: 3000 };
  vi.spyOn(body, 'getBoundingClientRect').mockImplementation(
    () => new DOMRect(0, 0, size.width, size.height),
  );
  return { body, markers, size };
};

const createPreview = (specs: readonly MarkerSpec[]) => {
  const root = document.createElement('div');
  vi.spyOn(root, 'getBoundingClientRect').mockReturnValue(
    new DOMRect(0, ROOT_TOP, 600, 800),
  );
  const created = createBody(specs);
  root.append(created.body);
  root.scrollTop = SCROLL_TOP;
  document.body.append(root);
  return { root, ...created };
};

const SPECS: readonly MarkerSpec[] = [
  { line: '3', top: 100 },
  { line: '8', top: 300 },
];
const MARKERS = [
  { line: 3, top: 100 },
  { line: 8, top: 300 },
];

const readCount = (markers: readonly HTMLElement[]): number =>
  markers.reduce(
    (sum, el) => sum + vi.mocked(el.getClientRects).mock.calls.length,
    0,
  );

// happy-dom delivers MutationObserver records from a timeout.
const flushMutations = () =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });

describe('createPreviewMarkerReader', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    document.body.replaceChildren();
  });

  it('returns the markers in root scroll coordinates', () => {
    const { root } = createPreview(SPECS);

    expect(createPreviewMarkerReader().read(root)).toEqual(MARKERS);
  });

  it('excludes elements without a box, with an invalid line, or not below the previous marker', () => {
    const { root } = createPreview([
      { line: '3', top: 100 },
      { line: '0', top: 150 },
      { line: '4.5', top: 160 },
      { line: 'abc', top: 170 },
      { line: '5', top: 100 },
      { line: '6', top: null },
      { line: '8', top: 300 },
    ]);

    expect(createPreviewMarkerReader().read(root)).toEqual(MARKERS);
  });

  it('returns no markers without a body element', () => {
    const root = document.createElement('div');

    expect(createPreviewMarkerReader().read(root)).toEqual([]);
  });

  // The number of layout reads is the contract here: it keeps the cost of a
  // sync independent of the number of blocks while the user scrolls.
  it('does not read the markers again while the preview is unchanged', () => {
    const { root, markers } = createPreview(SPECS);
    const reader = createPreviewMarkerReader();
    reader.read(root);
    const countAfterFirstRead = readCount(markers);

    root.scrollTop = SCROLL_TOP + 500;

    expect(reader.read(root)).toEqual(MARKERS);
    expect(readCount(markers)).toBe(countAfterFirstRead);
  });

  it('returns the new markers after the content changes at the same size', async () => {
    const { root, markers } = createPreview(SPECS);
    const reader = createPreviewMarkerReader();
    reader.read(root);

    markers[0].setAttribute('data-line', '4');
    await flushMutations();

    expect(reader.read(root)).toEqual([
      { line: 4, top: 100 },
      { line: 8, top: 300 },
    ]);
  });

  it.each([
    'width',
    'height',
  ] as const)('returns the new markers after only the %s changes', (dimension) => {
    const { root, markers, size } = createPreview(SPECS);
    const reader = createPreviewMarkerReader();
    reader.read(root);

    size[dimension] += 100;
    vi.mocked(markers[1].getClientRects).mockReturnValue(rectListAt(400));

    expect(reader.read(root)).toEqual([
      { line: 3, top: 100 },
      { line: 8, top: 400 },
    ]);
  });

  it('returns the markers of a body that replaced the previous one', () => {
    const { root, body } = createPreview(SPECS);
    const reader = createPreviewMarkerReader();
    reader.read(root);

    body.replaceWith(createBody([{ line: '2', top: 50 }]).body);

    expect(reader.read(root)).toEqual([{ line: 2, top: 50 }]);
  });
});
