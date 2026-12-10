import type { ToolAnnotations } from '@modelcontextprotocol/server';
import type { z } from 'zod';

import type { SupportedActionType } from '~/interfaces/activity';
import type SearchService from '~/server/service/search';

import type { McpCallerContext } from '../caller-context';

export type McpToolDeps = {
  readonly searchService: SearchService;
  readonly recordActivity: (
    caller: McpCallerContext,
    action: SupportedActionType,
  ) => Promise<void>;
};

export type McpToolDeclaration<
  TInput,
  TOutput extends { readonly result: string },
> = {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly action: SupportedActionType;
  readonly annotations: ToolAnnotations;
  readonly inputSchema: z.ZodType<TInput>;
  readonly outputSchema: z.ZodType<TOutput>;
  readonly run: (
    caller: McpCallerContext,
    input: TInput,
    deps: McpToolDeps,
  ) => Promise<TOutput>;
  // The `result` values that mean the tool did not do its job. Such an output
  // is returned with isError, which is how MCP reports a failed execution.
  readonly errorResults: readonly TOutput['result'][];
  // Returned when run throws or the caller cannot be read.
  readonly fallbackOutput: TOutput;
};

// A heterogeneous list needs an existential over TInput/TOutput. `run` takes
// TInput contravariantly while `inputSchema` produces it covariantly, so no
// concrete instantiation (`unknown`, `never`) can hold every declaration.
// biome-ignore lint/suspicious/noExplicitAny: existential type for a heterogeneous declaration list
export type AnyMcpToolDeclaration = McpToolDeclaration<any, any>;
