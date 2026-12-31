// Transport-independent tool implementations shared by more than one caller
// (the Mastra agent tools and the MCP server tools). Nothing under this
// feature may import @mastra/*, the MCP SDK, or LLM configuration.
export {
  pageContentSchema,
  type ReadPageContentInput,
  readPageContent,
  readPageContentInputSchema,
} from './read-page-content';
export {
  type SearchPagesInput,
  searchPageHitSchema,
  searchPages,
  searchPagesInputSchema,
} from './search-pages';
