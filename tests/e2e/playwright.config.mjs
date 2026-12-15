import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from '@playwright/test';

function resolveBrowserExecutable() {
  const override = process.env.BREVIK_E2E_BROWSER_EXE;
  if (override && fs.existsSync(override)) {
    return override;
  }
  if (process.platform !== 'win32') {
    return undefined;
  }
  const localAppData = process.env.LOCALAPPDATA || '';
  const pwCache = path.join(localAppData, 'ms-playwright');
  if (fs.existsSync(pwCache)) {
    const dirs = fs
      .readdirSync(pwCache, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name.startsWith('chromium-'))
      .map((d) => d.name)
      .sort()
      .reverse();
    for (const dir of dirs) {
      const candidate = path.join(pwCache, dir, 'chrome-win64', 'chrome.exe');
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }
  }
  for (const fallback of [
    'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe',
    'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe',
  ]) {
    if (fs.existsSync(fallback)) {
      return fallback;
    }
  }
  return undefined;
}

const spaPort = process.env.BREVIK_SPA_PORT || '4200';
const suite = process.env.BREVIK_PW_SUITE || 'e2e';
const isRecoverySuite = suite === 'recovery';
const isSecuritySuite = suite === 'security';
const jsonOut =
  process.env.BREVIK_E2E_JSON ||
  path.resolve(
    import.meta.dirname,
    '..',
    'qa',
    '.runtime',
    'reports',
    isRecoverySuite
      ? 'recovery-results.json'
      : isSecuritySuite
        ? 'security-results.json'
        : 'e2e-results.json',
  );

export default defineConfig({
  testDir: isRecoverySuite
    ? path.join(import.meta.dirname, 'recovery')
    : isSecuritySuite
      ? path.join(import.meta.dirname, 'security')
      : import.meta.dirname,
  testMatch: /.*\.spec\.mjs$/,
  testIgnore: isRecoverySuite || isSecuritySuite ? [] : ['**/recovery/**', '**/security/**'],
  timeout: isRecoverySuite ? 210_000 : isSecuritySuite ? 150_000 : 75_000,
  expect: {
    timeout: 15_000,
  },
  fullyParallel: false,
  workers: 1,
  retries: 0,
  reporter: [['list'], ['json', { outputFile: jsonOut }]],
  use: {
    baseURL: `http://127.0.0.1:${spaPort}`,
    headless: true,
    viewport: { width: 1440, height: 900 },
    actionTimeout: 15_000,
    navigationTimeout: 20_000,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: {
      executablePath: resolveBrowserExecutable(),
    },
  },
});
