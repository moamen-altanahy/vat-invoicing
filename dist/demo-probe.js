export async function rollbackProbe(pool) {
    const client = await pool.connect();
    try {
        const before = (await client.query('SELECT COUNT(*)::int AS n FROM customers')).rows[0].n;
        let failed = null;
        try {
            await client.query('BEGIN');
            await client.query('INSERT INTO customers (name) VALUES ($1)', ['demo rollback probe']);
            throw new Error('the demo fails on purpose, right after the insert');
        }
        catch (e) {
            failed = e.message;
            await client.query('ROLLBACK');
        }
        const after = (await client.query('SELECT COUNT(*)::int AS n FROM customers')).rows[0].n;
        return {
            table: 'customers',
            before,
            after,
            inserted: false,
            error: failed,
            note: 'a real transaction: the insert ran, then failed, then rolled back',
        };
    }
    finally {
        client.release();
    }
}
