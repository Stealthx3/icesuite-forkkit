#!/usr/bin/env node
// icesuite fork <command>: devkit runs this file with ICESUITE_ROOT set to the repository.
import { main } from '../lib/cli.mjs';

process.exitCode = await main(process.argv.slice(2));
