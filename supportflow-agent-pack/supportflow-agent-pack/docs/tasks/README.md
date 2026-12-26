# How to use the task files
Each task has: **Read** (PLAN.md sections: A product, B research, C architecture, D database, E API, F security, G roadmap, H testing, I repository), **Build**, **Edge cases**, **Done when** (acceptance criteria) and **Tests**.
If "Build" is bigger than one reviewable change, propose sub-steps and keep the same task ID.

## Shared definition of done (every task)
- [ ] `pnpm verify` and the relevant integration tests pass, output shown
- [ ] New endpoints and events have validation, permission and tenant isolation tests, including denials
- [ ] Migration explained, approved, applied to an empty and an existing database
- [ ] OpenAPI, docs and ADRs updated
- [ ] No secrets or sensitive data in code or logs
- [ ] Every "Done when" line reported as PASS, FAIL or NOT VERIFIED
- [ ] Meaningful commit message suggested
