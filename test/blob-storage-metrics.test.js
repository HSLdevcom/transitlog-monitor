import assert from "node:assert/strict";
import test from "node:test";
import { collectBlobStorageMetrics } from "../blob-storage-metrics.js";

test("groups blobs by UTC filename hour, including empty hours and the current partial hour", async () => {
  const prefixes = [];
  const writes = [];
  const container = {
    async *listBlobsFlat({ prefix }) {
      prefixes.push(prefix);
      if (prefix === "2026-11-23T") {
        yield { name: `${prefix}06-1_utc_VP.csv.zst`, properties: { contentLength: 10 } };
        yield { name: `${prefix}06-2_utc_VP.csv.zst`, properties: { contentLength: 15 } };
        yield { name: `${prefix}23-3_utc_VP.csv.zst`, properties: { contentLength: 20 } };
        yield { name: `${prefix}notes.txt`, properties: { contentLength: 100 } };
      } else {
        yield { name: `${prefix}00-1_utc_VP.csv.zst`, properties: { contentLength: 30 } };
        yield { name: `${prefix}01-1_utc_VP.csv.zst`, properties: { contentLength: 50 } };
      }
    },
  };
  const database = { async query(sql, values) { writes.push({ sql, values }); } };

  await collectBlobStorageMetrics(container, database, new Date("2026-11-24T00:05:00Z"));

  assert.deepEqual(prefixes, ["2026-11-23T", "2026-11-24T"]);
  const [hours, counts, sizes] = writes[0].values;
  assert.equal(hours.length, 24);
  assert.equal(hours[0], "2026-11-23T00:00:00.000Z");
  assert.equal(hours[23], "2026-11-23T23:00:00.000Z");
  assert.deepEqual(counts.map((count, hour) => [hour, count]).filter(([, count]) => count), [[6, 2], [23, 1]]);
  assert.equal(sizes[6], 25);
  assert.equal(sizes[23], 20);
  assert.equal(sizes[7], 0);
  assert.deepEqual(writes[1].values, [["2026-11-24T00:00:00.000Z"], [1], [30]]);
  assert.match(writes[0].sql, /ON CONFLICT \(metric_hour\) DO UPDATE/);
});

test("writes zero counts for elapsed empty hours and propagates database failures", async () => {
  const container = { async *listBlobsFlat() {} };
  const writes = [];
  const database = {
    async query(sql, values) {
      writes.push(values);
      if (writes.length === 2) throw new Error("database unavailable");
    },
  };

  await assert.rejects(
    collectBlobStorageMetrics(container, database, new Date("2026-01-01T10:00:00Z")),
    /database unavailable/,
  );
  assert.equal(writes[0][0][0], "2025-12-31T00:00:00.000Z");
  assert.equal(writes[0][0].length, 24);
  assert.deepEqual(writes[0][1], Array(24).fill(0));
  assert.equal(writes[1][0].length, 11);
  assert.equal(writes[1][0][10], "2026-01-01T10:00:00.000Z");
  assert.deepEqual(writes[1][1], Array(11).fill(0));
});

test("refreshes previous hours for late arrivals and deletions", async () => {
  let blobs = ["2026-11-23T23-1_utc_VP.csv.zst"];
  const rows = new Map();
  const container = {
    async *listBlobsFlat({ prefix }) {
      for (const name of blobs.filter((blob) => blob.startsWith(prefix))) {
        yield { name, properties: { contentLength: 10 } };
      }
    },
  };
  const database = {
    async query(sql, [hours, counts, sizes]) {
      hours.forEach((hour, index) => rows.set(hour, [counts[index], sizes[index]]));
    },
  };

  await collectBlobStorageMetrics(container, database, new Date("2026-11-24T00:05:00Z"));
  assert.deepEqual(rows.get("2026-11-23T23:00:00.000Z"), [1, 10]);
  assert.deepEqual(rows.get("2026-11-23T22:00:00.000Z"), [0, 0]);

  blobs = ["2026-11-23T22-1_utc_VP.csv.zst", "2026-11-23T22-2_utc_VP.csv.zst"];
  await collectBlobStorageMetrics(container, database, new Date("2026-11-24T01:05:00Z"));
  assert.deepEqual(rows.get("2026-11-23T23:00:00.000Z"), [0, 0]);
  assert.deepEqual(rows.get("2026-11-23T22:00:00.000Z"), [2, 20]);
});

test("does not store incomplete results when blob listing, hour or size fails", async () => {
  const database = { async query() { assert.fail("must not write incomplete results"); } };
  const brokenListing = {
    async *listBlobsFlat() { throw new Error("storage unavailable"); },
  };
  await assert.rejects(collectBlobStorageMetrics(brokenListing, database), /storage unavailable/);

  const invalidHour = {
    async *listBlobsFlat({ prefix }) {
      yield { name: `${prefix}24-1_utc_VP.csv.zst`, properties: { contentLength: 10 } };
    },
  };
  await assert.rejects(collectBlobStorageMetrics(invalidHour, database), /Invalid UTC hour/);

  const missingSize = {
    async *listBlobsFlat({ prefix }) {
      yield { name: `${prefix}00-1_utc_VP.csv.zst`, properties: {} };
    },
  };
  await assert.rejects(collectBlobStorageMetrics(missingSize, database), /Invalid content length/);
});
