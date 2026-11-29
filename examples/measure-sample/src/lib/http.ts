/** The API client: base URL, auth header and retries on 5xx. */
export const http = {
  async get<T>(path: string): Promise<T> {
    for (let attempt = 1; ; attempt++) {
      const response = await globalThis.fetch(`${process.env.API_URL}${path}`, { headers: { authorization: `Bearer ${process.env.API_TOKEN}` } });
      if (response.ok) return (await response.json()) as T;
      if (response.status < 500 || attempt === 3) throw new Error(`GET ${path}: ${response.status}`);
    }
  },
};
