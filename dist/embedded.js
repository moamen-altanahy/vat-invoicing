// Local-dev convenience: start a real PostgreSQL (binaries from npm) when DATABASE_URL is not set.
import EmbeddedPostgres from 'embedded-postgres';
import fs from 'node:fs';
export async function startEmbedded({ dir = './.pgdata', port = 54330, persistent = true } = {}) {
    const fresh = !fs.existsSync(dir);
    const pgInst = new EmbeddedPostgres({
        databaseDir: dir,
        user: 'postgres',
        password: 'postgres',
        port,
        persistent,
        onLog: () => { },
        onError: () => { },
    });
    if (fresh)
        await pgInst.initialise();
    await pgInst.start();
    if (fresh)
        await pgInst.createDatabase('invoicing');
    return {
        url: `postgres://postgres:postgres@localhost:${port}/invoicing`,
        stop: () => pgInst.stop(),
    };
}
