#!/usr/bin/env node
'use strict';
// Lists the daily backups kept in the GitHub data repo, and puts a workspace back from one.
// Needs NEXA_GITHUB_REPO and NEXA_GITHUB_TOKEN, the same values the online server uses. It doesn't need
// NEXA_DATA_KEY: it only moves saved copies around, without opening them.
//   node bin/nexa-backups.js list
//   node bin/nexa-backups.js restore <workspace> <backup>     (backup as the list shows it, like 2026-12-07)
const os = require('node:os');
const { githubStoreFromEnv } = require('../server/github-store');

async function main([cmd, name, dir]) {
  const store = githubStoreFromEnv({ ...process.env, NEXA_DATA_KEY: '', NEXA_DATA_OLD_KEYS: '' }, os.tmpdir());
  if (!store) throw new Error('set NEXA_GITHUB_REPO and NEXA_GITHUB_TOKEN first');
  if (cmd === 'list') {
    const list = await store.listBackups();
    if (!list.length) return console.log('No backups yet. The first one is kept on the first save of a day.');
    for (const b of list) console.log(`${b.dir}  ${b.workspaces.sort().join(', ')}`);
    return;
  }
  if (cmd === 'restore' && name && dir) {
    await store.restoreBackup(name, dir);
    console.log(`Put back ${name} from ${dir}. The running server brings it in within a minute. The copy it replaced is kept as a backup too.`);
    return;
  }
  console.log('Use: nexa-backups list, or nexa-backups restore <workspace> <backup>');
  process.exitCode = 2;
}

main(process.argv.slice(2)).catch((e) => { console.error('Could not do that: ' + e.message); process.exitCode = 1; });
