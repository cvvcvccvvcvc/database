import assert from "node:assert/strict";
import { appendFile, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";

import apiSchema from "@gaph-browser/contracts/api-v1.schema.json" with {
  type: "json",
};
import { Ajv2020 } from "ajv/dist/2020.js";

import { buildApp } from "../src/app.js";
import { loadRelease } from "../src/release.js";
import { parseVariantQuery } from "../src/repository.js";
import { createCumulativeTestRelease, createTestRelease } from "./release-fixture.js";

test("parses variants with an empty indel allele", () => {
  assert.deepEqual(parseVariantQuery("2:200:>A", 100), {
    chromosome: "2",
    position1: 200,
    ref: "",
    alt: "A",
    tileId: 1,
  });
  assert.deepEqual(parseVariantQuery("2:200:T>", 100), {
    chromosome: "2",
    position1: 200,
    ref: "T",
    alt: "",
    tileId: 1,
  });
  assert.throws(
    () => parseVariantQuery("2:200:>", 100),
    /must contain REF or ALT/,
  );
});

test("serves a cumulative release without changing the API", async (context) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "gaph-api-cumulative-"));
  const release = await createCumulativeTestRelease(temporary);
  const app = await buildApp({ releaseDir: release });
  context.after(async () => {
    await app.close();
    await rm(temporary, { recursive: true, force: true });
  });

  const summary = await app.inject({ method: "GET", url: "/api/v1/release" });
  assert.equal(summary.statusCode, 200, summary.body);
  assert.deepEqual(summary.json().sourceRunIds, ["synthetic_run"]);

  await rm(
    path.join(
      temporary,
      "database/shards/test-release/variants/chromosome=6",
    ),
    { recursive: true },
  );

  const gene = await app.inject({ method: "GET", url: "/api/v1/genes/672" });
  assert.equal(gene.statusCode, 200, gene.body);
  assert.equal(gene.json().variants[0].variantKey, "17:43050000:A>G");

  const variant = await app.inject({
    method: "GET",
    url: "/api/v1/search?q=17:43050000:A%3EG",
  });
  assert.equal(variant.statusCode, 200, variant.body);
  assert.equal(variant.json().variants[0].variantKey, "17:43050000:A>G");

  const support = await app.inject({
    method: "GET",
    url: `/api/v1/variants/${encodeURIComponent("17:43050000:A>G")}` +
      "/ortholog-support?limit=10&offset=0",
  });
  assert.equal(support.statusCode, 200, support.body);
  assert.equal(support.json().pagination.total, 2);
});

test("serves the first release, gene, and variant API slice", async (context) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "gaph-api-"));
  const release = await createTestRelease(temporary);
  const app = await buildApp({ releaseDir: release });
  context.after(async () => {
    await app.close();
    await rm(temporary, { recursive: true, force: true });
  });

  const releaseResponse = await app.inject({
    method: "GET",
    url: "/api/v1/release",
  });
  assert.equal(releaseResponse.statusCode, 200);
  const releasePayload = releaseResponse.json();
  assertContract("releaseResponse", releasePayload);
  assert.equal(releasePayload.releaseId, "test-release");

  const exploreResponse = await app.inject({
    method: "GET",
    url: "/api/v1/explore",
  });
  assert.equal(exploreResponse.statusCode, 200);
  const explorePayload = exploreResponse.json();
  assertContract("exploreResponse", explorePayload);
  assert.equal(explorePayload.genes[0].geneId, "672");
  assert.equal(explorePayload.variants[0].variantKey, "17:43050000:A>G");

  const emptyAltResponse = await app.inject({
    method: "GET",
    url: `/api/v1/variants/${encodeURIComponent("6:167830000:C>")}`,
  });
  assert.equal(emptyAltResponse.statusCode, 200, emptyAltResponse.body);
  const emptyAltPayload = emptyAltResponse.json();
  assertContract("variantDetailResponse", emptyAltPayload);
  assert.equal(emptyAltPayload.variant.ref, "C");
  assert.equal(emptyAltPayload.variant.alt, "");
  assert.equal(emptyAltPayload.variant.eventType, "del");

  const searchResponse = await app.inject({
    method: "GET",
    url: "/api/v1/genes?q=BRCA",
  });
  assert.equal(searchResponse.statusCode, 200);
  const searchPayload = searchResponse.json();
  assertContract("geneSearchResponse", searchPayload);
  assert.equal(searchPayload.total, 1);
  assert.equal(searchPayload.items[0].geneId, "672");

  const unifiedGeneSearch = await app.inject({
    method: "GET",
    url: "/api/v1/search?q=BRCA1",
  });
  assert.equal(unifiedGeneSearch.statusCode, 200);
  const unifiedGenePayload = unifiedGeneSearch.json();
  assertContract("searchResponse", unifiedGenePayload);
  assert.equal(unifiedGenePayload.kind, "gene");
  assert.equal(unifiedGenePayload.genes[0].geneId, "672");

  for (const query of [
    "chr17:43050000:A>G",
    "17%2043050000%20A%20G",
    "17:43050000",
  ]) {
    const variantSearch = await app.inject({
      method: "GET",
      url: `/api/v1/search?q=${query}`,
    });
    assert.equal(variantSearch.statusCode, 200, variantSearch.body);
    const payload = variantSearch.json();
    assertContract("searchResponse", payload);
    assert.equal(payload.kind, "variant");
    assert.equal(payload.total, 1);
    assert.equal(payload.variants[0].variantKey, "17:43050000:A>G");
  }

  const geneResponse = await app.inject({
    method: "GET",
    url: "/api/v1/genes/672?limit=10&offset=0",
  });
  assert.equal(geneResponse.statusCode, 200);
  const genePayload = geneResponse.json();
  assertContract("geneDetailResponse", genePayload);
  assert.equal(genePayload.gene.symbol, "BRCA1");
  assert.equal(genePayload.pagination.total, 1);
  assert.equal(genePayload.variants[0].variantKey, "17:43050000:A>G");

  const geneEvidenceResponse = await app.inject({
    method: "GET",
    url: "/api/v1/genes/672/evidence?limit=10&offset=0",
  });
  assert.equal(geneEvidenceResponse.statusCode, 200);
  const geneEvidencePayload = geneEvidenceResponse.json();
  assertContract("geneEvidenceResponse", geneEvidencePayload);
  assert.equal(geneEvidencePayload.items[0].annotation.clinvarSignificance, "Pathogenic");
  assert.equal(geneEvidencePayload.items[0].strategies[0].strategy, "minimap2_asm20");

  const variantResponse = await app.inject({
    method: "GET",
    url: `/api/v1/variants/${encodeURIComponent("17:43050000:A>G")}`,
  });
  assert.equal(variantResponse.statusCode, 200);
  const variantPayload = variantResponse.json();
  assertContract("variantDetailResponse", variantPayload);
  assert.equal(variantPayload.variant.position1, 43_050_000);
  assert.equal(variantPayload.genes[0].geneId, "672");

  const variantEvidenceResponse = await app.inject({
    method: "GET",
    url: `/api/v1/variants/${encodeURIComponent("17:43050000:A>G")}/evidence`,
  });
  assert.equal(variantEvidenceResponse.statusCode, 200);
  const variantEvidencePayload = variantEvidenceResponse.json();
  assertContract("variantEvidenceResponse", variantEvidencePayload);
  assert.equal(variantEvidencePayload.items[0].geneId, "672");
  assert.equal(variantEvidencePayload.items[0].annotation.gnomadAf, 0.00025);

  const orthologSupportResponse = await app.inject({
    method: "GET",
    url: `/api/v1/variants/${encodeURIComponent("17:43050000:A>G")}` +
      "/ortholog-support?geneId=672&strategy=minimap2_asm20&limit=1&offset=0",
  });
  assert.equal(orthologSupportResponse.statusCode, 200, orthologSupportResponse.body);
  const orthologSupportPayload = orthologSupportResponse.json();
  assertContract("variantOrthologSupportResponse", orthologSupportPayload);
  assert.equal(orthologSupportPayload.pagination.total, 2);
  assert.equal(orthologSupportPayload.items.length, 1);
  assert.equal(orthologSupportPayload.items[0].taxname, "Mus musculus");
  assert.equal(orthologSupportPayload.items[0].supportRowCount, 2);
});

test("returns stable client errors", async (context) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "gaph-api-errors-"));
  const release = await createTestRelease(temporary);
  const app = await buildApp({ releaseDir: release });
  context.after(async () => {
    await app.close();
    await rm(temporary, { recursive: true, force: true });
  });

  const missingGene = await app.inject({
    method: "GET",
    url: "/api/v1/genes/999999",
  });
  assert.equal(missingGene.statusCode, 404);
  assertContract("errorResponse", missingGene.json());
  assert.equal(missingGene.json().error.code, "gene_not_found");

  const invalidVariant = await app.inject({
    method: "GET",
    url: "/api/v1/variants/not-a-variant",
  });
  assert.equal(invalidVariant.statusCode, 400);
  assertContract("errorResponse", invalidVariant.json());
  assert.equal(invalidVariant.json().error.code, "invalid_variant");

  const invalidSearch = await app.inject({
    method: "GET",
    url: "/api/v1/genes",
  });
  assert.equal(invalidSearch.statusCode, 400);
  assertContract("errorResponse", invalidSearch.json());

  const blankSearch = await app.inject({
    method: "GET",
    url: "/api/v1/genes?q=%20%20%20",
  });
  assert.equal(blankSearch.statusCode, 400);
  assert.equal(blankSearch.json().error.code, "invalid_request");

  const invalidVariantSearch = await app.inject({
    method: "GET",
    url: "/api/v1/search?q=17:not-a-position",
  });
  assert.equal(invalidVariantSearch.statusCode, 400);
  assert.equal(
    invalidVariantSearch.json().error.code,
    "invalid_variant_query",
  );
});

test("rejects release files changed after publication", async (context) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "gaph-api-release-"));
  const release = await createTestRelease(temporary);
  context.after(async () => {
    await rm(temporary, { recursive: true, force: true });
  });

  await appendFile(path.join(release, "genes.parquet"), "changed");
  await assert.rejects(
    loadRelease(release),
    /Release table size changed for genes/,
  );
});

test("rejects changed cumulative catalogs and shard manifests", async (context) => {
  const first = await mkdtemp(path.join(os.tmpdir(), "gaph-api-catalog-check-"));
  const second = await mkdtemp(path.join(os.tmpdir(), "gaph-api-shard-check-"));
  context.after(async () => {
    await Promise.all([
      rm(first, { recursive: true, force: true }),
      rm(second, { recursive: true, force: true }),
    ]);
  });

  const catalogRelease = await createCumulativeTestRelease(first);
  await appendFile(path.join(catalogRelease, "genes.parquet"), "changed");
  await assert.rejects(loadRelease(catalogRelease), /Catalog size changed: genes/);

  const shardRelease = await createCumulativeTestRelease(second);
  await appendFile(
    path.join(second, "database/shards/test-release/manifest.json"),
    "changed",
  );
  await assert.rejects(loadRelease(shardRelease), /Shard manifest changed/);
});

function assertContract(definition: string, payload: unknown): void {
  const ajv = new Ajv2020({ strict: true });
  ajv.addSchema(apiSchema);
  const validate = ajv.getSchema(`api-v1.schema.json#/$defs/${definition}`);
  assert.notEqual(validate, undefined);
  assert.equal(validate?.(payload), true, JSON.stringify(validate?.errors));
}
