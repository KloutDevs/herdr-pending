# Security policy

herdr-pending runs locally, has no network access of its own and only talks to your herdr server through the `herdr` CLI. Still, it executes on behalf of coding agents and forwards text to them, so we take reports seriously.

## Supported versions

Only the latest release on `main` gets fixes.

## Reporting a vulnerability

Please **do not open a public issue**. Use [GitHub private vulnerability reporting](https://github.com/KloutDevs/herdr-pending/security/advisories/new) with a description, the steps to reproduce and the impact you expect. You will get an answer within a week.

Things that are in scope, for example: a crafted item text that makes the panel or an agent run unintended commands, a way for one herdr session to read or alter another user's data, or a lock/rename race that corrupts `pending.json`.
