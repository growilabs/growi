import axios, { type AxiosRequestConfig, type AxiosResponse } from 'axios';

/**
 * orval mutator. The `axios.get()` / `axios.post()` calls orval 7 generates by
 * default do not type-check with axios >= 1.19.
 */
export const request = <T>(
  config: AxiosRequestConfig,
  options?: AxiosRequestConfig,
): Promise<AxiosResponse<T>> =>
  axios.request<T>({
    ...options,
    ...config,
    headers: { ...config.headers, ...options?.headers },
  });
