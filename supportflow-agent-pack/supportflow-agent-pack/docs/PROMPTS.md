# Prompts to paste into Freebuff

## Start a task (new chat each time)
Read AGENTS.md and docs/PROGRESS.md. Take the next task only. Show your plan and wait for my "go".

## Review (new chat, after the task)
Act as a strict reviewer of the uncommitted changes for task T-___. Do not edit. Check each acceptance criterion and each invariant in AGENTS.md. Look for tests that cannot fail, skipped tests, `any`, stubs, unused code, unrequested features, missing denial cases and tenant leaks. Run `pnpm verify`. List findings by severity with file and line.

## Fix
Fix only these findings: ___. Add a test that fails without each fix. Do not change anything else.

## Stuck
Stop editing. State the exact error, what you tried, two hypotheses and how to tell them apart.
