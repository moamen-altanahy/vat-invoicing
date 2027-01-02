// Two runtime packages ship without type declarations. The shapes below cover exactly what this
// project calls, so a call to anything else is a compile error rather than a silent `any`.
declare module 'embedded-postgres' {
  export default class EmbeddedPostgres {
    constructor(opts: {
      databaseDir: string;
      user: string;
      password: string;
      port: number;
      persistent: boolean;
      onLog: () => void;
      onError: () => void;
    });
    initialise(): Promise<void>;
    start(): Promise<void>;
    createDatabase(name: string): Promise<void>;
    stop(): Promise<void>;
  }
}

declare module 'pdfkit' {
  const PDFDocument: unknown;
  export default PDFDocument;
}
