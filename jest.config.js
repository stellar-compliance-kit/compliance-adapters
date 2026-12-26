/**
 * Root Jest config: runs every package suite as a Jest project so `npm test`
 * gives a single run with a combined coverage report. Per-package
 * `npm test --workspace=<pkg>` still uses each package's own jest.config.js.
 * The project list is derived from the root package.json workspaces so new
 * workspace packages are included automatically. e2e-tests is excluded (needs
 * Docker); run it with `npm run test:e2e`.
 */
const { workspaces = [] } = require('./package.json');
const excludedWorkspaces = new Set(['e2e-tests']);
const packages = workspaces.filter((pkg) => !excludedWorkspaces.has(pkg));

module.exports = {
  projects: [
    ...packages.map((p) => `<rootDir>/${p}`),
    {
      displayName: 'cli',
      rootDir: __dirname,
      preset: 'ts-jest',
      testEnvironment: 'node',
      testMatch: ['<rootDir>/test/cli.spec.ts', '<rootDir>/test/changelog-check.test.ts'],
      transform: {
        '^.+\\\\.tsx?$': ['ts-jest', { tsconfig: 'tsconfig.base.json' }],
      },
    },
  ],
  coverageDirectory: '<rootDir>/coverage',
  coverageReporters: ['text-summary', 'lcov', 'json-summary'],
  preset: 'ts-jest',
  testEnvironment: 'node',
  testMatch: ['**/test/*.test.ts', '**/test/*.spec.ts'],
  transform: {
    '^.+\\\\.tsx?$': ['ts-jest', { tsconfig: 'tsconfig.base.json' }],
  },
};
