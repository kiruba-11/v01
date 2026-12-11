import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { config } from 'dotenv';

const root = new URL('../../../', import.meta.url);
const workspace = new URL('../', import.meta.url);
const paths = [new URL('.env.local', root), new URL('.env', root),
  new URL('.env.local', workspace), new URL('.env', workspace)];
const file = paths.map(url => fileURLToPath(url)).find(path => existsSync(path));
if (file) {
  const result = config({ path: file });
  if (result.error) throw result.error;
}
