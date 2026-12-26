/**
 * Copyright (c) 2026 stellar-compliance-kit
 * SPDX-License-Identifier: MIT
 */

const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');

// Derive packages from the root workspaces so new workspace packages are picked
// up automatically. e2e-tests needs Docker and is excluded from the root Jest run.
const rootPkg = JSON.parse(fs.readFileSync(path.join(rootDir, 'package.json'), 'utf8'));
const packages = (rootPkg.workspaces || []).filter((pkg) => pkg !== 'e2e-tests');
// Longest names first so nested workspaces (examples/*) match before their parent.
const packagesByLength = [...packages].sort((a, b) => b.length - a.length);

function packageForFile(filePath) {
  const abs = path.isAbsolute(filePath) ? filePath : path.resolve(rootDir, filePath);
  const rel = path.relative(rootDir, abs).split(path.sep).join('/');
  return packagesByLength.find((pkg) => rel === pkg || rel.startsWith(`${pkg}/`));
}

function emptyMetrics() {
  return {
    statements: { covered: 0, total: 0 },
    branches: { covered: 0, total: 0 },
    functions: { covered: 0, total: 0 },
    lines: { covered: 0, total: 0 },
  };
}

const metricsByPackage = new Map();
const lcovByPackage = new Map();

function addMetric(pkg, metric, entry) {
  if (!entry) return;
  if (!metricsByPackage.has(pkg)) metricsByPackage.set(pkg, emptyMetrics());
  const target = metricsByPackage.get(pkg)[metric];
  target.covered += entry.covered || 0;
  target.total += entry.total || 0;
}

function splitRootLcov(lcovContent) {
  const records = lcovContent.match(/TN:[\s\S]*?end_of_record[^\S\r\n]*\r?\n?/g) ?? [];
  for (const record of records) {
    const sf = record.match(/^SF:(.+)$/m)?.[1];
    if (!sf) continue;
    const pkg = packageForFile(sf.trim());
    if (!pkg) continue;
    const previous = lcovByPackage.get(pkg) ?? '';
    const suffix = record.endsWith('\n') ? '' : '\n';
    lcovByPackage.set(pkg, previous + record + suffix);
  }
}

function readRootCoverage() {
  const rootSummaryPath = path.join(rootDir, 'coverage', 'coverage-summary.json');
  if (!fs.existsSync(rootSummaryPath)) return false;

  const summary = JSON.parse(fs.readFileSync(rootSummaryPath, 'utf8'));
  let found = false;
  for (const [file, entry] of Object.entries(summary)) {
    if (file === 'total' || !entry) continue;
    const pkg = packageForFile(file);
    if (!pkg) continue;
    addMetric(pkg, 'statements', entry.statements);
    addMetric(pkg, 'branches', entry.branches);
    addMetric(pkg, 'functions', entry.functions);
    addMetric(pkg, 'lines', entry.lines);
    found = true;
  }

  const rootLcovPath = path.join(rootDir, 'coverage', 'lcov.info');
  if (fs.existsSync(rootLcovPath)) {
    splitRootLcov(fs.readFileSync(rootLcovPath, 'utf8'));
  }
  return found;
}

function readPerPackageCoverage() {
  let found = false;
  for (const pkg of packages) {
    const summaryPath = path.join(rootDir, pkg, 'coverage', 'coverage-summary.json');
    if (!fs.existsSync(summaryPath)) continue;
    const summary = JSON.parse(fs.readFileSync(summaryPath, 'utf8'));
    const total = summary.total;
    if (!total) continue;
    addMetric(pkg, 'statements', total.statements);
    addMetric(pkg, 'branches', total.branches);
    addMetric(pkg, 'functions', total.functions);
    addMetric(pkg, 'lines', total.lines);
    found = true;
  }
  return found;
}

function pct(metric) {
  if (!metric.total) return 100;
  return Number(((metric.covered / metric.total) * 100).toFixed(2));
}

function toSummaryTotal(metrics) {
  const summarize = (metric) => ({
    total: metric.total,
    covered: metric.covered,
    skipped: metric.total - metric.covered,
    pct: pct(metric),
  });
  return {
    total: {
      lines: summarize(metrics.lines),
      statements: summarize(metrics.statements),
      functions: summarize(metrics.functions),
      branches: summarize(metrics.branches),
    },
  };
}

function writePackageCoverage() {
  for (const [pkg, metrics] of metricsByPackage) {
    const coverageDir = path.join(rootDir, pkg, 'coverage');
    fs.mkdirSync(coverageDir, { recursive: true });
    fs.writeFileSync(
      path.join(coverageDir, 'coverage-summary.json'),
      `${JSON.stringify(toSummaryTotal(metrics), null, 2)}\n`,
      'utf8',
    );
  }
  for (const [pkg, lcov] of lcovByPackage) {
    const coverageDir = path.join(rootDir, pkg, 'coverage');
    fs.mkdirSync(coverageDir, { recursive: true });
    fs.writeFileSync(path.join(coverageDir, 'lcov.info'), lcov, 'utf8');
  }
}

const hasRootData = readRootCoverage();
if (!hasRootData) {
  readPerPackageCoverage();
}

for (const pkg of packages) {
  if (!metricsByPackage.has(pkg)) {
    console.warn(
      `Warning: Coverage data not found for ${pkg} at ${path.join(rootDir, pkg, 'coverage')}`,
    );
  }
}

if (metricsByPackage.size === 0) {
  console.error('Error: No coverage data found. Run the tests with --coverage first.');
  process.exit(1);
}

const totalStmts = { covered: 0, total: 0 };
const totalBranch = { covered: 0, total: 0 };
const totalFuncs = { covered: 0, total: 0 };
const totalLines = { covered: 0, total: 0 };
const rows = [];

for (const pkg of packages) {
  const metrics = metricsByPackage.get(pkg);
  if (!metrics) continue;

  totalStmts.covered += metrics.statements.covered;
  totalStmts.total += metrics.statements.total;

  totalBranch.covered += metrics.branches.covered;
  totalBranch.total += metrics.branches.total;

  totalFuncs.covered += metrics.functions.covered;
  totalFuncs.total += metrics.functions.total;

  totalLines.covered += metrics.lines.covered;
  totalLines.total += metrics.lines.total;

  rows.push({
    pkg,
    stmtsPct: `${pct(metrics.statements)}% (${metrics.statements.covered}/${metrics.statements.total})`,
    branchPct: `${pct(metrics.branches)}% (${metrics.branches.covered}/${metrics.branches.total})`,
    funcsPct: `${pct(metrics.functions)}% (${metrics.functions.covered}/${metrics.functions.total})`,
    linesPct: `${pct(metrics.lines)}% (${metrics.lines.covered}/${metrics.lines.total})`,
  });
}

if (rows.length === 0 || totalLines.total === 0) {
  console.error('Error: No coverage data found in the coverage report.');
  process.exit(1);
}

if (hasRootData) {
  writePackageCoverage();
}

function calcPct(metrics) {
  if (metrics.total === 0) return '0%';
  const pctValue = ((metrics.covered / metrics.total) * 100).toFixed(2);
  return `${pctValue}% (${metrics.covered}/${metrics.total})`;
}

const overallStmts = calcPct(totalStmts);
const overallBranch = calcPct(totalBranch);
const overallFuncs = calcPct(totalFuncs);
const overallLines = calcPct(totalLines);

let markdown = `## 📊 Combined Code Coverage Report\n\n`;
markdown += `| Package | Statements | Branches | Functions | Lines |\n`;
markdown += `| :--- | :--- | :--- | :--- | :--- |\n`;

for (const r of rows) {
  markdown += `| **${r.pkg}** | ${r.stmtsPct} | ${r.branchPct} | ${r.funcsPct} | ${r.linesPct} |\n`;
}

markdown += `| **Combined Total** | **${overallStmts}** | **${overallBranch}** | **${overallFuncs}** | **${overallLines}** |\n`;

if (rows.length === 0) {
  console.error('Error: No per-package coverage data found. Run jest --coverage with --coverageDirectory set per package, or use the per-package coverage workflow.');
  process.exit(1);
}

console.log(markdown);

const summaryFile = process.env.GITHUB_STEP_SUMMARY;
if (summaryFile) {
  fs.appendFileSync(summaryFile, markdown, 'utf8');
  console.log('Appended coverage report to $GITHUB_STEP_SUMMARY.');
}
