import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { PGlite } from '@electric-sql/pglite';
import pg from 'pg';

const schema = `
CREATE TABLE IF NOT EXISTS users (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  login text NOT NULL UNIQUE,
  password_hash text NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
  token_hash text PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  expires_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_expires_at_idx ON sessions(expires_at);
CREATE TABLE IF NOT EXISTS quizzes (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  revision integer NOT NULL,
  content jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS rooms (
  code text PRIMARY KEY,
  version integer NOT NULL,
  content jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS media (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users(id),
  type text NOT NULL,
  data bytea
);
ALTER TABLE media ADD COLUMN IF NOT EXISTS data bytea;
`;

export async function connectDatabase(options) {
  let connection;
  if (options.databaseUrl) {
    connection = new pg.Pool({ connectionString: options.databaseUrl });
    await connection.query(schema);
  } else {
    const dataDir = options.dataDir ?? resolve('.data', 'pg');
    if (dataDir !== 'memory://') await mkdir(dataDir, { recursive: true });
    connection = new PGlite(dataDir);
    await connection.exec(schema);
  }
  return {
    query: (sql, params = []) => connection.query(sql, params),
    close: () => options.databaseUrl ? connection.end() : connection.close(),
  };
}
