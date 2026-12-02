import { config } from 'dotenv';
import { initializeDatabase, getPool } from './init.js';

config({ path: '../../.env.local' });
config({ path: '../../../.env.local' });
config();

async function main() {
  try {
    console.log('Starting database migrations...');

    await initializeDatabase();

    console.log('Database migrations completed successfully.');
  } catch (error) {
    console.error('Database migration failed:', error);
    process.exitCode = 1;
  } finally {
    await getPool().end();
  }
}

main();
