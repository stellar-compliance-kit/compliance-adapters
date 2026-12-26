/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

const fs = require('node:fs');
const path = require('node:path');

const workflowsDir = path.resolve(__dirname, '..', '.github', 'workflows');
const files = fs
  .readdirSync(workflowsDir)
  .filter((file) => /\.ya?ml$/.test(file))
  .sort();

const errors = [];

for (const file of files) {
  const filePath = path.join(workflowsDir, file);
  const lines = fs.readFileSync(filePath, 'utf8').split('\n');

  lines.forEach((line, index) => {
    const match = line.match(/^\s*(?:-\s*)?uses:\s*(['"]?)([^'"\s#]+)\1\s*(?:#\s*(.*))?$/);
    if (!match) return;

    const ref = match[2];
    if (ref.startsWith('./')) return;

    const atIndex = ref.lastIndexOf('@');
    const hash = atIndex === -1 ? '' : ref.slice(atIndex + 1);
    const pinned = /^[0-9a-f]{40}$/i.test(hash);
    const comment = match[3] ?? '';
    const hasVersion = /^v?\d/.test(comment.trim());

    if (!pinned) {
      errors.push(`${file}:${index + 1}: action "${ref}" is not pinned to a full commit hash`);
    } else if (!hasVersion) {
      errors.push(`${file}:${index + 1}: action "${ref}" is missing a version comment`);
    }
  });
}

if (errors.length > 0) {
  for (const error of errors) {
    console.error(`::error::${error}`);
  }
  process.exit(1);
}

console.log(`All GitHub Actions in ${files.length} workflow file(s) are pinned.`);
