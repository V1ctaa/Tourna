import pg from 'pg';
export type Pool = pg.Pool;
export type Client = pg.PoolClient;
export const createPool = () => new pg.Pool({ max: 10 });   // connection settings come from PG* environment variables
