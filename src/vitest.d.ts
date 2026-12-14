// Registers @testing-library/jest-dom's custom matchers (toBeInTheDocument,
// toHaveTextContent, ...) onto Vitest's `expect` / `Assertion` types.
//
// This declaration lives under src/ on purpose: the production type-check
// (`tsc -b` -> tsconfig.app.json) only includes "src", so the matcher type
// augmentation must be reachable from there for the *.test.tsx files it
// compiles. The matchers' runtime registration happens separately in
// test/setup.ts (vitest `setupFiles`).
import '@testing-library/jest-dom/vitest';
