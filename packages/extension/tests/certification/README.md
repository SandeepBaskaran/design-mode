# Certification correction regressions

Run from the repository root with existing workspace dependencies, Playwright and selenium-webdriver available (or supplied through NODE_PATH). Browser binaries may be selected through CHROME_BINARY, FIREFOX_BINARY and GECKODRIVER. No personal browser profile is used; browsers use disposable profiles and block non-loopback network access.

```sh
npm run build:extension
npm run build --workspace=@designmode-app/mcp-local
npm run build --workspace=@designmode-app/cli
npm run test:extension
npm test --workspace=@designmode-app/mcp-local
node --test packages/extension/tests/certification/browser-evaluators.test.cjs
node packages/extension/tests/certification/run.cjs chrome
node packages/extension/tests/certification/run.cjs firefox
node packages/extension/tests/certification/run.cjs mcp
python3 packages/cli/test/setup-certification.py
python3 packages/extension/tests/mcp-lifecycle.py
```

The suite runner resolves fixtures, the extension build and output inside its own repository, overriding inherited DM_CERTIFICATION_* / DM_EXTENSION_DIST / DM_ACCEPTANCE_OUT values. Evidence goes to `.correction-evidence/{chrome,firefox,mcp}`; setup/lifecycle evidence also stays under `.correction-evidence`. Python PTY checks require macOS/Linux. MCP requires both companion and agent CLI builds.

## Harness security

Chrome receives function objects and structured arguments, never interpolated executable strings. Firefox loads one fixed local dispatcher (base64 transport of the unchanged source, no argument substitution), then receives allowlisted action names and structured-cloned data. Unknown actions and string functions are rejected. No eval/new Function, CodeQL suppression or custom query/model is used. The harness unit tests include quote/backtick/interpolation payloads.

## Observed verification

- Extension build passed; extension unit suite: 186/186.
- MCP build passed; MCP unit suite: 55/55.
- Agent CLI build passed.
- Harness security tests: 4/4.
- Real installed Chrome corrections: 3/3; Firefox native-sidebar corrections: 4/4.
- Real installed extension plus local MCP/CLI: 33/33 assertions.
- Original installed acceptance suite after harness rewrite: Chrome 14/14, Firefox 16/16.
- Setup CLI: 22 evidence records; private config and backup modes, existing/dangling symlink rejection, PTY approve/decline, repeat/conflict/force, diagnostics and local CLI checked.
- Lifecycle: 5 records, including EOF, SIGINT/SIGTERM and foreign port preservation.
- Cloud security unit suite: 8/8; native Chromium rich-text regression passed.
- Official CodeQL 2.27.0 / javascript-queries 2.4.5 `Security/CWE-094/ImproperCodeSanitization.ql` (`js/bad-code-sanitization`): fresh database, exit 0, zero SARIF results.
