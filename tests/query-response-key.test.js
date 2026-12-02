/**
 * Regression tests: query() must read the key ZeroDB actually returns.
 *
 * `Collection.query()` always returned zero matches. It read
 *
 *     const results = data?.results || data || [];
 *     const resultArr = Array.isArray(results) ? results : [];
 *
 * but ZeroDB's /v1/projects/{id}/database/vectors/search responds with the
 * VectorSearchResult envelope:
 *
 *     {"vectors": [...], "total_count": N, "search_time_ms": F}
 *
 * `data?.results` is undefined there, so it fell back to `data` — the envelope
 * object itself — and the `Array.isArray()` guard then produced `[]`. Every
 * query came back empty with no exception and no warning.
 *
 * `get()` in the same file read `data?.vectors || data?.results` correctly, so
 * the shape was known and the two paths had simply drifted apart. The same
 * inconsistency exists in the Python package (AINative-Studio/chromadb-zerodb#2,
 * line 174 vs 328), and the shared root cause — the response key differing by
 * endpoint — is tracked at AINative-Studio/core#11341.
 *
 * The bug is present in BOTH builds (index.js and index.cjs). index.cjs is
 * `main`, so CommonJS consumers were affected too.
 */

import { describe, it, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { Client } from "../index.js";

let fetchResponses = [];

globalThis.fetch = function (url, opts) {
  const resp = fetchResponses.shift() || { status: 200, body: {} };
  return Promise.resolve({
    ok: resp.status >= 200 && resp.status < 300,
    status: resp.status,
    text: () =>
      Promise.resolve(
        typeof resp.body === "string" ? resp.body : JSON.stringify(resp.body),
      ),
    json: () => Promise.resolve(resp.body),
  });
};

beforeEach(() => {
  fetchResponses = [];
});

function newCollection() {
  const client = new Client({
    apiKey: "zdb_test_key",
    projectId: "proj_test",
    baseUrl: "https://fake.zerodb.test",
  });
  return client.createCollection("test_docs");
}

// Exactly what ZeroDB returns from /database/vectors/search.
const VECTORS_ENVELOPE = {
  vectors: [
    {
      vector_id: "doc1",
      document: "unique marker alpha7",
      metadata: { topic: "testing" },
      distance: 0.02,
    },
  ],
  total_count: 1,
  search_time_ms: 12.3,
};

describe("query() response key", () => {
  it("returns the match from a 'vectors' envelope", async () => {
    const col = await newCollection();
    fetchResponses.push({ status: 200, body: VECTORS_ENVELOPE });

    const out = await col.query({ queryEmbeddings: [[0.1, 0.2, 0.3]], nResults: 5 });

    assert.deepEqual(
      out.ids[0],
      ["doc1"],
      "query() dropped the match — it is reading 'results' from a 'vectors' envelope",
    );
    assert.deepEqual(out.documents[0], ["unique marker alpha7"]);
    assert.deepEqual(out.metadatas[0], [{ topic: "testing" }]);
  });

  it("returns empty for a genuinely empty result", async () => {
    // The opposite failure mode: the fix must not invent rows.
    const col = await newCollection();
    fetchResponses.push({ status: 200, body: { vectors: [], total_count: 0 } });

    const out = await col.query({ queryEmbeddings: [[0.1, 0.2, 0.3]], nResults: 5 });

    assert.deepEqual(out.ids[0], []);
    assert.deepEqual(out.documents[0], []);
  });

  it("still reads a 'results' envelope (fallback)", async () => {
    const col = await newCollection();
    fetchResponses.push({
      status: 200,
      body: { results: [{ vector_id: "r1", document: "from results" }] },
    });

    const out = await col.query({ queryEmbeddings: [[0.1, 0.2, 0.3]], nResults: 5 });
    assert.deepEqual(out.ids[0], ["r1"]);
  });

  it("still reads a bare array (fallback)", async () => {
    const col = await newCollection();
    fetchResponses.push({
      status: 200,
      body: [{ vector_id: "l1", document: "from list" }],
    });

    const out = await col.query({ queryEmbeddings: [[0.1, 0.2, 0.3]], nResults: 5 });
    assert.deepEqual(out.ids[0], ["l1"]);
  });

  it("does not mistake the envelope object for a result array", async () => {
    // The precise mechanism of the bug: falling back to `data` yielded a
    // non-array, which the Array.isArray guard silently turned into [].
    const col = await newCollection();
    fetchResponses.push({ status: 200, body: VECTORS_ENVELOPE });

    const out = await col.query({ queryEmbeddings: [[0.1, 0.2, 0.3]], nResults: 5 });
    assert.equal(out.ids[0].length, 1, "envelope object was treated as the result set");
  });
});

describe("get() reads the same key", () => {
  it("reads 'vectors', so the two paths cannot drift apart again", async () => {
    const col = await newCollection();
    fetchResponses.push({
      status: 200,
      body: { vectors: [{ vector_id: "g1", document: "via get" }] },
    });

    const out = await col.get({ ids: ["g1"] });
    assert.ok(out.ids.includes("g1"));
  });
});
