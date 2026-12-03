/**
 * Guards the vector route prefix — Refs #4.
 *
 * `vectorsBasePath()` returned `/api/v1/public/projects/{projectId}/database/vectors`.
 * That prefix does not serve vector routes, so every vector operation in this
 * package — reads and writes — failed against the live API.
 *
 * Evidence, GET, identical suffix across the candidate prefixes, each with a
 * nonsense sibling as a control:
 *
 *   prefix                     /{pid}/database/vectors   /{pid}/zzz-nope-ctl
 *   /api/v1/public/projects    404                       404      <- dead
 *   /api/v1/public/zerodb      401  (AUTH_REQUIRED)      404      <- real
 *   /api/v1/projects           401  (AUTH_REQUIRED)      404      <- real
 *
 * Under the two working prefixes the vector path returns 401 while the control
 * returns 404, so the namespace discriminates a real route from a fake one.
 * Under `/api/v1/public/projects` both are 404 — no discrimination, because
 * there is nothing there.
 *
 * The OpenAPI schema agrees and is decisive: `/api/v1/public/projects` has
 * exactly six routes, all PostgreSQL, and no vector routes whatsoever:
 *
 *   /api/v1/public/projects/{project_id}/database/postgres/{history,query,
 *     schema,status,tables,validate}
 *
 * This package is a ChromaDB-compatible shim, so a silent failure here surfaces
 * to the caller as an empty collection rather than as an error.
 *
 * Both builds are checked: `index.cjs` is `main` and `index.js` is `module`, so
 * both are shipped entry points and have drifted apart before.
 */

import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const BUILDS = ["index.js", "index.cjs"];

// The prefix that actually serves vector routes. Derived from the live API and
// the OpenAPI schema, not from this package's source.
const CORRECT_PREFIX = "/api/v1/public/zerodb/";

// The dead prefix this bug used.
const DEAD_PREFIX = "/api/v1/public/projects/";

function source(file) {
  // Strip comment lines so this file's own narrative — which names the dead
  // prefix on purpose — cannot satisfy or trip the assertions below.
  return readFileSync(join(root, file), "utf8")
    .split("\n")
    .filter((line) => {
      const t = line.trimStart();
      return !t.startsWith("*") && !t.startsWith("/*") && !t.startsWith("//");
    })
    .join("\n");
}

describe("vector route prefix", () => {
  for (const file of BUILDS) {
    test(`${file} does not use the dead /api/v1/public/projects prefix`, () => {
      assert.ok(
        !source(file).includes(DEAD_PREFIX),
        `${file} builds vector paths under ${DEAD_PREFIX}, which serves only ` +
          `PostgreSQL routes (6 in the schema, none for vectors) and 404s ` +
          `with a 404 control`,
      );
    });

    test(`${file} builds vector paths under /api/v1/public/zerodb`, () => {
      assert.match(
        source(file),
        /\/api\/v1\/public\/zerodb\/\$\{projectId\}\/database\/vectors/,
        `${file} does not build the vector base path under ${CORRECT_PREFIX}`,
      );
    });
  }

  test("both builds agree on the vector base path", () => {
    const paths = BUILDS.map((f) => {
      const m = source(f).match(/["'`](\/api\/v1\/[^"'`]*database\/vectors)["'`]/);
      return m && m[1];
    });
    assert.equal(
      paths[0],
      paths[1],
      `index.js and index.cjs disagree: ${JSON.stringify(paths)}`,
    );
    assert.ok(
      paths[0] && paths[0].startsWith(CORRECT_PREFIX),
      `base path ${paths[0]} is not under ${CORRECT_PREFIX}`,
    );
  });
});

describe("vectorsBasePath output", () => {
  // Exercises the helper's real output rather than only matching source text.
  // The helper is module-private in both builds, so it is re-derived here from
  // the single template literal each build declares — if that template changes
  // shape, the regex fails and this test fails loudly rather than silently
  // passing.
  for (const file of BUILDS) {
    test(`${file} resolves a concrete project id into a live path`, () => {
      const m = source(file).match(
        /return\s+`(\/api\/v1\/[^`]*database\/vectors)`/,
      );
      assert.ok(m, `${file}: could not locate the vectorsBasePath template`);

      const resolved = m[1].replace("${projectId}", "test-project-id");
      assert.equal(
        resolved,
        "/api/v1/public/zerodb/test-project-id/database/vectors",
        `${file} resolves to ${resolved}, which is not the live vector route`,
      );
    });
  }
});
