#!/usr/bin/env node
import { main } from '../src/cli.js';
main(process.argv.slice(2)).catch((e) => {
  process.stdout.write('\x1b[?25h\x1b[?2004l');
  console.error(e?.stack || e);
  process.exit(1);
});
