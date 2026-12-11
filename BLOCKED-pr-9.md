## Kind: design

# PR #9 is superseded by the base: close it?

The conflict is in `package-lock.json` only. `develop` already resolves lodash to 4.18.1 and `package.json` requires `^4.18.1` (moved there by #14, which closed #13). This PR bumps the lockfile to 4.17.23, which is older than what the base has and would not satisfy `package.json`.

Merging `origin/develop` in (resolved from the base's lockfile, then `npm install --package-lock-only --ignore-scripts --no-audit --no-fund`) leaves a tree identical to `develop`: the PR would have no diff. I committed that merge locally (e782b31) and did not push it. Taking 4.17.23 instead would be a downgrade that reintroduces what #14 fixed.

Recommendation: close PR #9 as superseded by #14. No gate re-run was owed: the merged tree equals the base's.
