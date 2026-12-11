# Releasing

Releases are published to npm by the **Publish to npm** GitHub Action (`.github/workflows/publish.yml`). It uses npm Trusted Publishing, so no npm token is stored in GitHub, and npm shows a provenance badge linking each version to the commit and workflow that built it.

## Package name

The package is published as `system-health-checker`. Versions up to 2.4.0 were published as `@srikarp/system-health-monitor`, which is deprecated and points here.

The first version under a new name must be published manually (`npm login`, then `npm publish`), because npm can only add a trusted publisher to a package that already exists.

## One-time setup (npm account owner)

Do this when you are ready to publish the next version: npm deletes a new trusted-publisher setup that has not been used within 2 days.

1. Sign in at [npmjs.com](https://www.npmjs.com) and open [system-health-checker](https://www.npmjs.com/package/system-health-checker) > **Settings**.
2. Under **Trusted Publisher**, choose **GitHub Actions** and enter exactly (case-sensitive):

   | Field | Value |
   | --- | --- |
   | Organization or user | `srikar045p` |
   | Repository | `system-health-checker` |
   | Workflow filename | `publish.yml` |
   | Environment name | leave empty |
   | Allowed actions | tick **npm publish** |

3. Save. npm does not check these values when you save; a mistake shows up only as an authentication error when the workflow publishes.
4. **Within 2 days**, publish a new version through the workflow (next section).

If you leave **npm publish** unticked, npm only accepts *staged* publishes, which wait for you to approve them with 2FA on npmjs.com. This workflow uses direct `npm publish`, so it would fail with an authentication error.

## Publishing a release

1. Bump the version on `main` and push the commit and tag:

   ```bash
   npm version minor        # or patch / major / 2.5.0; updates package.json and creates tag v2.5.0
   git push --follow-tags
   ```

2. Add a section for the version to `CHANGELOG.md` (before step 1, so it is in the tagged commit).
3. On GitHub: **Releases** > **Draft a new release** > choose the tag (for example `v2.5.0`) > paste the changelog section > **Publish release**.
4. The **Publish to npm** workflow starts automatically. Follow it under **Actions**; its summary links to the new version on npm.

Mark the GitHub Release as a pre-release, or use a version such as `3.0.0-beta.1`, to publish under the `next` dist-tag instead of `latest`.

## Publishing an existing tag

**Actions** > **Publish to npm** > **Run workflow**, enter the tag (for example `v2.4.0`) and run it. Use this for a tag whose Release was created before the workflow existed, or to retry after fixing the npm setup.

## What the workflow checks before publishing

- The tag matches the `version` in `package.json`.
- That version is not already on npm (npm never allows republishing a version).
- `npm test` and the TypeScript type check pass.
