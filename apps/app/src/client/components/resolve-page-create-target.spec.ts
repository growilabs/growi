import { resolvePageCreateTarget } from './resolve-page-create-target';

const existingPaths = new Set(['/Sandbox', '/Sandbox/a']);
const isExistingPage = async (path: string): Promise<boolean> =>
  existingPaths.has(path);

describe('resolvePageCreateTarget', () => {
  describe('creates an untitled page under the parent', () => {
    it.each`
      input            | expectedParentPath
      ${''}            | ${'/'}
      ${'   '}         | ${'/'}
      ${'/'}           | ${'/'}
      ${'Sandbox/'}    | ${'/Sandbox'}
      ${'/Sandbox/'}   | ${'/Sandbox'}
      ${'/Sandbox/a/'} | ${'/Sandbox/a'}
    `(
      '"$input" -> parentPath "$expectedParentPath" without path',
      async ({ input, expectedParentPath }) => {
        expect(
          await resolvePageCreateTarget(input, isExistingPage),
        ).toStrictEqual({
          parentPath: expectedParentPath,
        });
      },
    );
  });

  describe('creates the page at the given path', () => {
    it.each`
      input                    | expectedPath            | expectedParentPath
      ${'Sandbox'}             | ${'/Sandbox'}           | ${'/'}
      ${'/Sandbox/child'}      | ${'/Sandbox/child'}     | ${'/Sandbox'}
      ${' /Sandbox/child '}    | ${'/Sandbox/child'}     | ${'/Sandbox'}
      ${'/Docs/NewPage/'}      | ${'/Docs/NewPage'}      | ${'/Docs'}
      ${'/Sandbox/new-child/'} | ${'/Sandbox/new-child'} | ${'/Sandbox'}
    `(
      '"$input" -> path "$expectedPath"',
      async ({ input, expectedPath, expectedParentPath }) => {
        expect(
          await resolvePageCreateTarget(input, isExistingPage),
        ).toStrictEqual({
          path: expectedPath,
          parentPath: expectedParentPath,
        });
      },
    );
  });
});
