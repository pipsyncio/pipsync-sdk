# Contributing

Thank you for improving the PipSync SDK.

## Scope

This repository covers documented read operations, report schedule creation,
webhook verification, models, errors, and safe transport behavior. Do not add
trade execution, live credentials, proprietary prompts, production payloads, or
undocumented internal endpoints.

## Development

1. Create a focused branch and keep fixtures synthetic.
2. Update Node.js and Python implementations together when shared behavior changes.
3. Add unit tests for success, invalid input, authentication/error shape,
   retry behavior, and security boundaries as applicable.
4. Run `npm run test:all` from the repository root.
5. Run `PYTHONPATH=python/src python -m unittest discover -s python/tests -v`.
6. Update `CHANGELOG.md` for user-visible changes.

Never make tests depend on a production PipSync account, network access, a real
API key, or customer data. By contributing, you agree that your contribution is
licensed under Apache-2.0.
