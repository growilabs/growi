import { describe, expect, it } from 'vitest';

import { MCP_TOOL_DECLARATIONS } from '.';

describe('MCP_TOOL_DECLARATIONS', () => {
  it('publishes exactly search_pages and get_page_content', () => {
    expect(
      MCP_TOOL_DECLARATIONS.map((declaration) => declaration.name),
    ).toEqual(['search_pages', 'get_page_content']);
  });

  it('has no duplicate tool names', () => {
    const names = MCP_TOOL_DECLARATIONS.map((declaration) => declaration.name);
    expect(new Set(names).size).toBe(names.length);
  });

  it('marks every tool as read-only', () => {
    for (const declaration of MCP_TOOL_DECLARATIONS) {
      expect(declaration.annotations.readOnlyHint).toBe(true);
    }
  });
});
