# Contributing to FreshClone

Thanks for helping make FreshClone better.

## Before opening a PR

1. Fork and clone the repository.
2. Use Node.js 22 or newer for the release tooling.
3. Run `npm install`.
4. Run `npm test`.
5. Press `F5` in VS Code to launch an Extension Development Host and test the behavior on a disposable project.

Keep new scanners conservative. FreshClone should report a blocker only when it has strong evidence. If a project might intentionally be configured another way, prefer a warning or informational result.

## Privacy rule

FreshClone is local-only. Contributions must not add telemetry, analytics, remote code upload, third-party API calls, or secret-value collection without an explicit project-level discussion and a clearly documented opt-in design.

## Fixes that execute commands

Never execute a fix silently. Any terminal command must be shown to the user and require an explicit action before it runs.

## Pull requests

Include:

- what changed;
- how you tested it;
- a small reproduction project or fixture when practical;
- screenshots for visible UI changes.
