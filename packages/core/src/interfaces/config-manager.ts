/**
 * Available configuration sources
 */
export const ConfigSource = {
  env: 'env',
  db: 'db',
} as const;
export type ConfigSource = (typeof ConfigSource)[keyof typeof ConfigSource];

/**
 * How a config loader parses an environment variable string
 */
export type ConfigEnvVarType = 'string' | 'number' | 'boolean' | 'object';

type EnvVarTypeOf<T> = [T] extends [boolean]
  ? 'boolean'
  : [T] extends [number]
    ? 'number'
    : [T] extends [string]
      ? 'string'
      : 'object';

/**
 * Metadata for a configuration value
 */
export interface ConfigDefinition<T> {
  defaultValue: T;
  envVarName?: string;
  /**
   * How to parse the value of `envVarName`.
   * Falls back to `typeof defaultValue` when omitted.
   */
  envVarType?: ConfigEnvVarType;
  isSecret?: boolean;
}

type RequireEnvVarType<T> =
  | { envVarName?: undefined }
  | { envVarName: string; envVarType: EnvVarTypeOf<NonNullable<T>> };

// Without envVarType the loader falls back to typeof defaultValue: a null
// default parses the env var as JSON, which loses a plain string, and an
// undefined default keeps the raw string, which fits only a string config.
type EnvVarTypeRequirement<T> = null extends T
  ? [NonNullable<T>] extends [string]
    ? RequireEnvVarType<T>
    : unknown
  : undefined extends T
    ? [NonNullable<T>] extends [string]
      ? unknown
      : RequireEnvVarType<T>
    : unknown;

/**
 * Helper function for defining configurations with type safety
 */
export const defineConfig = <T>(
  config: Omit<ConfigDefinition<T>, 'envVarType'> & {
    envVarType?: EnvVarTypeOf<NonNullable<T>>;
  } & EnvVarTypeRequirement<T>,
): ConfigDefinition<T> => config;

/**
 * Interface for loading configuration values
 */
// biome-ignore lint/suspicious/noExplicitAny: ignore
export interface IConfigLoader<K extends string, V extends Record<K, any>> {
  /**
   * Load configurations from environment variables
   */
  loadFromEnv(): Promise<RawConfigData<K, V>>;

  /**
   * Load configurations from database
   */
  loadFromDB(): Promise<RawConfigData<K, V>>;
}

// biome-ignore lint/suspicious/noExplicitAny: ignore
export type RawConfigData<K extends string, V extends Record<K, any>> = Record<
  K,
  {
    value: V[K];
    definition?: ConfigDefinition<V[K]>;
  }
>;

export type UpdateConfigOptions = {
  skipPubsub?: boolean;
  removeIfUndefined?: boolean;
};

/**
 * Interface for managing configuration values
 */
// biome-ignore lint/suspicious/noExplicitAny: ignore
export interface IConfigManager<K extends string, V extends Record<K, any>> {
  /**
   * Load configurations
   * @param options.source - Specify which source to load from
   */
  loadConfigs(options?: { source?: ConfigSource }): Promise<void>;

  /**
   * Get a configuration value
   */
  getConfig<T extends K>(key: T, source?: ConfigSource): V[T];

  /**
   * Update a configuration value
   */
  updateConfig<T extends K>(
    key: T,
    value: V[T],
    options?: UpdateConfigOptions,
  ): Promise<void>;

  /**
   * Update multiple configuration values
   */
  updateConfigs(
    updates: Partial<{ [T in K]: V[T] }>,
    options?: UpdateConfigOptions,
  ): Promise<void>;

  /**
   * Remove multiple configuration values
   */
  removeConfigs(keys: K[], options?: UpdateConfigOptions): Promise<void>;

  /**
   * Get environment variables managed with ConfigDefinitions
   */
  getManagedEnvVars(showSecretValues: boolean): Record<string, string>;
}
