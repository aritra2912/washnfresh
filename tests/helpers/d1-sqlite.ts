import { DatabaseSync } from 'node:sqlite';

/**
 * Minimal D1Database-compatible shim backed by Node's built-in node:sqlite
 * so unit/integration tests run locally with zero native addons.
 */
export function createSqliteD1(): { db: D1Database; raw: DatabaseSync } {
  const raw = new DatabaseSync(':memory:');
  raw.exec('PRAGMA foreign_keys = ON;');

  const makeStatement = (sql: string, params: unknown[] = []): D1PreparedStatement => {
    const stmt = {
      bind(...values: unknown[]) {
        return makeStatement(sql, values);
      },
      async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
        const prepared = raw.prepare(sql);
        const row = prepared.get(...(params as [])) as Record<string, unknown> | undefined;
        if (!row) {
          return null;
        }
        if (colName !== undefined) {
          return (row[colName] as T) ?? null;
        }
        return row as T;
      },
      async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
        const prepared = raw.prepare(sql);
        const results = prepared.all(...(params as [])) as T[];
        return {
          results,
          success: true,
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: results.length,
            rows_written: 0,
            last_row_id: 0,
            changed_db: false,
            changes: 0,
          },
        };
      },
      async run(): Promise<D1Result> {
        const prepared = raw.prepare(sql);
        const info = prepared.run(...(params as []));
        return {
          results: [],
          success: true,
          meta: {
            duration: 0,
            size_after: 0,
            rows_read: 0,
            rows_written: Number(info.changes),
            last_row_id: Number(info.lastInsertRowid),
            changed_db: Number(info.changes) > 0,
            changes: Number(info.changes),
          },
        };
      },
      async raw<T = unknown[]>(): Promise<T[]> {
        const prepared = raw.prepare(sql);
        const rows = prepared.all(...(params as [])) as Record<string, unknown>[];
        return rows.map((row) => Object.values(row)) as T[];
      },
    };
    return stmt as unknown as D1PreparedStatement;
  };

  const d1 = {
    prepare(sql: string) {
      return makeStatement(sql);
    },
    async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
      const results: D1Result<T>[] = [];
      raw.exec('BEGIN;');
      try {
        for (const s of statements) {
          results.push((await s.run()) as D1Result<T>);
        }
        raw.exec('COMMIT;');
        return results;
      } catch (err) {
        raw.exec('ROLLBACK;');
        throw err;
      }
    },
    async exec(sql: string): Promise<D1ExecResult> {
      raw.exec(sql);
      return { count: 0, duration: 0 };
    },
    async dump(): Promise<ArrayBuffer> {
      throw new Error('dump() is not implemented in test shim');
    },
    withSession() {
      throw new Error('withSession() is not implemented in test shim');
    },
  };

  return { db: d1 as unknown as D1Database, raw };
}
