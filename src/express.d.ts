// The slice of Express 5 this project uses, declared here because the framework's own type
// packages are not installed. It is deliberately narrow: anything the app does not call is absent,
// so a call that needs a new member shows up as a compile error instead of silently passing.
declare module 'express' {
  import type { Server } from 'node:http';

  export interface Req {
    method: string;
    url: string;
    originalUrl: string;
    baseUrl: string;
    path: string;
    params: Record<string, string>;
    query: Record<string, string | undefined>;
    body: unknown;
    ip?: string;
    secure: boolean;
    id?: string;
    headers: Record<string, string | string[] | undefined>;
    get(name: string): string | undefined;
    is(type: string): string | false | null;
  }

  export interface Res {
    statusCode: number;
    setHeader(name: string, value: string | number): void;
    set(name: string, value: string): Res;
    status(code: number): Res;
    json(body: unknown): Res;
    // the dashboard page and its CSV export send text, not JSON
    send(body: string): Res;
    sendFile(path: string, opts?: { headers?: Record<string, string> }): void;
    on(event: 'finish', cb: () => void): void;
  }

  export type Next = (err?: unknown) => void;
  export type Handler = (req: Req, res: Res, next: Next) => void | Promise<void>;

  export interface Router {
    use(...args: unknown[]): Router;
    get(path: string | RegExp, ...handlers: Handler[]): Router;
    post(path: string | RegExp, ...handlers: Handler[]): Router;
    put(path: string | RegExp, ...handlers: Handler[]): Router;
    patch(path: string | RegExp, ...handlers: Handler[]): Router;
    delete(path: string | RegExp, ...handlers: Handler[]): Router;
  }

  export interface App extends Router {
    disable(name: string): void;
    set(name: string, value: unknown): void;
    listen(port: number, cb?: () => void): Server;
  }

  export interface ExpressFactory {
    (): App;
    Router(): Router;
    json(opts?: { limit?: string }): Handler;
    static(root: string, opts?: Record<string, unknown>): Handler;
  }

  const express: ExpressFactory;
  export default express;
}
