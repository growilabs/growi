import { VAULT_PLACEMENT_FORMAT_VERSION } from '@growi/core/dist/interfaces/vault';

export type VaultReadiness =
  | { readonly kind: 'ready' }
  | { readonly kind: 'bootstrap-not-done'; readonly state: string }
  | { readonly kind: 'rebuild-required' };

/**
 * Decides whether clones are accepted. The format version is checked first:
 * while the stored content is in another format, the bootstrap state says
 * nothing about whether the content can be served.
 */
export const decideReadiness = (input: {
  readonly bootstrapState: string | null;
  readonly contentFormatVersion: number | null | undefined;
}): VaultReadiness => {
  if (input.contentFormatVersion !== VAULT_PLACEMENT_FORMAT_VERSION) {
    return { kind: 'rebuild-required' };
  }
  if (input.bootstrapState !== 'done') {
    return {
      kind: 'bootstrap-not-done',
      state: input.bootstrapState ?? 'pending',
    };
  }
  return { kind: 'ready' };
};
