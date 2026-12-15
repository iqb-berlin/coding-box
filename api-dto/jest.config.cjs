module.exports = {
  displayName: 'api-dto',
  preset: '../jest.preset.js',
  testEnvironment: 'node',
  transform: { '^.+\\.ts$': ['ts-jest', { tsconfig: '<rootDir>/tsconfig.spec.json' }] },
  coverageDirectory: '../coverage/api-dto',
  coverageReporters: ['text', 'lcov'],
  // Exclude declaration-only transport types. Include DTOs with executable rules.
  collectCoverageFrom: [
    '**/*.ts', '!**/*dto.ts', '!**/*.spec.ts',
    'coding/export-request.dto.ts', 'coding/missings-profiles.dto.ts',
    'files/test-results-upload-progress.dto.ts'
  ]
};
