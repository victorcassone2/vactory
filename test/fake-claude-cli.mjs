#!/usr/bin/env node
// A stand-in for Claude Code's CLI subcommands (plugin, mcp): records each call in $FAKE_CLI_LOG with its
// folder and standard input; exits 1 when the call's words contain $FAKE_CLI_FAIL.
import { appendFileSync, readFileSync } from 'node:fs';
const args = process.argv.slice(2);
let input = '';
try {
  if (args.includes('-')) input = readFileSync(0, 'utf8');
} catch {}
if (process.env.FAKE_CLI_LOG) appendFileSync(process.env.FAKE_CLI_LOG, JSON.stringify({ args, cwd: process.cwd(), input }) + '\n');
if (process.env.FAKE_CLI_FAIL && args.join(' ').includes(process.env.FAKE_CLI_FAIL)) {
  process.stderr.write(`Error: refused ${args.join(' ')}\n`);
  process.exit(1);
}
process.stdout.write('✔ done\n');
