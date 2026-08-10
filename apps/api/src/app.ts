import Fastify, {
  type FastifyError,
  type FastifyInstance,
} from "fastify";
import type {
  ErrorResponse,
  ExploreResponse,
  GeneDetailResponse,
  GeneEvidenceResponse,
  SearchResponse,
  VariantDetailResponse,
  VariantEvidenceResponse,
  VariantOrthologSupportResponse,
} from "@gaph-browser/contracts/api";

import { loadRelease } from "./release.js";
import { parseVariantQuery, ReleaseRepository } from "./repository.js";

interface BuildAppOptions {
  releaseDir: string;
  logger?: boolean;
}

interface GeneSearchQuery {
  q: string;
  limit?: number;
}

interface SearchQuery {
  q: string;
  limit?: number;
}

interface GeneParams {
  geneId: string;
}

interface GeneDetailQuery {
  limit?: number;
  offset?: number;
}

interface VariantParams {
  variantKey: string;
}

interface OrthologSupportQuery {
  geneId?: string;
  strategy?: string;
  limit?: number;
  offset?: number;
}

export async function buildApp(options: BuildAppOptions): Promise<FastifyInstance> {
  const release = await loadRelease(options.releaseDir);
  const repository = await ReleaseRepository.open(release);
  const app = Fastify({ logger: options.logger ?? false });

  app.addHook("onClose", async () => {
    repository.close();
  });

  app.get("/api/v1/release", async () => release.summary);

  app.get("/api/v1/explore", async (): Promise<ExploreResponse> => {
    return repository.getExploreExamples(6);
  });

  app.get<{ Querystring: SearchQuery }>(
    "/api/v1/search",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["q"],
          properties: {
            q: { type: "string", minLength: 1, maxLength: 500 },
            limit: { type: "integer", minimum: 1, maximum: 50 },
          },
        },
      },
    },
    async (request, reply): Promise<SearchResponse | ErrorResponse> => {
      const query = request.query.q.trim();
      if (query === "") {
        reply.code(400);
        return errorResponse("invalid_request", "Search query must not be blank");
      }

      let variantQuery;
      try {
        variantQuery = parseVariantQuery(
          query,
          release.manifest.builder.tile_size_bp,
        );
      } catch (error) {
        if (error instanceof TypeError) {
          reply.code(400);
          return errorResponse("invalid_variant_query", error.message);
        }
        throw error;
      }

      const limit = request.query.limit ?? 20;
      if (variantQuery !== null) {
        const result = await repository.searchVariants(variantQuery, limit);
        return {
          kind: "variant",
          genes: [],
          variants: result.variants,
          total: result.total,
        };
      }

      const result = await repository.searchGenes(query, limit);
      return {
        kind: "gene",
        genes: result.items,
        variants: [],
        total: result.total,
      };
    },
  );

  app.get<{ Querystring: GeneSearchQuery }>(
    "/api/v1/genes",
    {
      schema: {
        querystring: {
          type: "object",
          additionalProperties: false,
          required: ["q"],
          properties: {
            q: { type: "string", minLength: 1, maxLength: 100 },
            limit: { type: "integer", minimum: 1, maximum: 50 },
          },
        },
      },
    },
    async (request, reply) => {
      const query = request.query.q.trim();
      if (query === "") {
        reply.code(400);
        return errorResponse("invalid_request", "Gene query must not be blank");
      }
      return repository.searchGenes(query, request.query.limit ?? 20);
    },
  );

  app.get<{ Params: GeneParams; Querystring: GeneDetailQuery }>(
    "/api/v1/genes/:geneId",
    {
      schema: {
        params: {
          type: "object",
          additionalProperties: false,
          required: ["geneId"],
          properties: {
            geneId: { type: "string", minLength: 1, maxLength: 32 },
          },
        },
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            limit: { type: "integer", minimum: 1, maximum: 200 },
            offset: { type: "integer", minimum: 0, maximum: 10_000_000 },
          },
        },
      },
    },
    async (request, reply): Promise<GeneDetailResponse | ErrorResponse> => {
      const gene = await repository.getGene(request.params.geneId);
      if (gene === null) {
        reply.code(404);
        return errorResponse("gene_not_found", "Gene was not found in this release");
      }
      const limit = request.query.limit ?? 50;
      const offset = request.query.offset ?? 0;
      const page = await repository.getGeneVariants(gene, limit, offset);
      return {
        gene,
        variants: page.variants,
        pagination: { total: page.total, limit, offset },
      };
    },
  );

  app.get<{ Params: VariantParams }>(
    "/api/v1/variants/:variantKey",
    {
      schema: {
        params: {
          type: "object",
          additionalProperties: false,
          required: ["variantKey"],
          properties: {
            variantKey: { type: "string", minLength: 1, maxLength: 500 },
          },
        },
      },
    },
    async (request, reply): Promise<VariantDetailResponse | ErrorResponse> => {
      let variant;
      try {
        variant = await repository.getVariant(request.params.variantKey);
      } catch (error) {
        if (error instanceof TypeError) {
          reply.code(400);
          return errorResponse("invalid_variant", error.message);
        }
        throw error;
      }
      if (variant === null) {
        reply.code(404);
        return errorResponse(
          "variant_not_found",
          "Variant was not found in this release",
        );
      }
      return {
        variant,
        genes: await repository.getVariantGenes(request.params.variantKey),
      };
    },
  );

  app.get<{ Params: VariantParams; Querystring: OrthologSupportQuery }>(
    "/api/v1/variants/:variantKey/ortholog-support",
    {
      schema: {
        params: {
          type: "object",
          additionalProperties: false,
          required: ["variantKey"],
          properties: {
            variantKey: { type: "string", minLength: 1, maxLength: 500 },
          },
        },
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            geneId: { type: "string", minLength: 1, maxLength: 32 },
            strategy: { type: "string", minLength: 1, maxLength: 200 },
            limit: { type: "integer", minimum: 1, maximum: 200 },
            offset: { type: "integer", minimum: 0, maximum: 10_000_000 },
          },
        },
      },
    },
    async (request, reply): Promise<VariantOrthologSupportResponse | ErrorResponse> => {
      if (!repository.hasOrthologSupport()) {
        reply.code(404);
        return errorResponse(
          "ortholog_support_unavailable",
          "Exact ortholog support is not available in this release",
        );
      }
      const limit = request.query.limit ?? 100;
      const offset = request.query.offset ?? 0;
      try {
        const result = await repository.getVariantOrthologSupport(
          request.params.variantKey,
          limit,
          offset,
          {
            ...(request.query.geneId === undefined
              ? {}
              : { geneId: request.query.geneId }),
            ...(request.query.strategy === undefined
              ? {}
              : { strategy: request.query.strategy }),
          },
        );
        return {
          items: result.items,
          pagination: { total: result.total, limit, offset },
        };
      } catch (error) {
        if (error instanceof TypeError) {
          reply.code(400);
          return errorResponse("invalid_variant", error.message);
        }
        throw error;
      }
    },
  );

  app.get<{ Params: GeneParams; Querystring: GeneDetailQuery }>(
    "/api/v1/genes/:geneId/evidence",
    {
      schema: {
        params: {
          type: "object",
          additionalProperties: false,
          required: ["geneId"],
          properties: {
            geneId: { type: "string", minLength: 1, maxLength: 32 },
          },
        },
        querystring: {
          type: "object",
          additionalProperties: false,
          properties: {
            limit: { type: "integer", minimum: 1, maximum: 200 },
            offset: { type: "integer", minimum: 0, maximum: 10_000_000 },
          },
        },
      },
    },
    async (request, reply): Promise<GeneEvidenceResponse | ErrorResponse> => {
      if (!repository.hasEvidence()) {
        reply.code(404);
        return errorResponse(
          "evidence_unavailable",
          "Evidence is not available in this release",
        );
      }
      const gene = await repository.getGene(request.params.geneId);
      if (gene === null) {
        reply.code(404);
        return errorResponse(
          "gene_not_found",
          "Gene was not found in this release",
        );
      }
      return {
        items: await repository.getGeneEvidence(
          gene,
          request.query.limit ?? 50,
          request.query.offset ?? 0,
        ),
      };
    },
  );

  app.get<{ Params: VariantParams }>(
    "/api/v1/variants/:variantKey/evidence",
    {
      schema: {
        params: {
          type: "object",
          additionalProperties: false,
          required: ["variantKey"],
          properties: {
            variantKey: { type: "string", minLength: 1, maxLength: 500 },
          },
        },
      },
    },
    async (request, reply): Promise<VariantEvidenceResponse | ErrorResponse> => {
      if (!repository.hasEvidence()) {
        reply.code(404);
        return errorResponse(
          "evidence_unavailable",
          "Evidence is not available in this release",
        );
      }
      try {
        return {
          items: await repository.getVariantEvidence(request.params.variantKey),
        };
      } catch (error) {
        if (error instanceof TypeError) {
          reply.code(400);
          return errorResponse("invalid_variant", error.message);
        }
        throw error;
      }
    },
  );

  app.setNotFoundHandler(async (_request, reply) => {
    reply.code(404);
    return errorResponse("route_not_found", "API route was not found");
  });

  app.setErrorHandler<FastifyError>(async (error, request, reply) => {
    if (error.validation !== undefined) {
      reply.code(400);
      return errorResponse("invalid_request", error.message);
    }
    request.log.error(error);
    reply.code(500);
    return errorResponse("internal_error", "The request could not be completed");
  });

  return app;
}

function errorResponse(code: string, message: string): ErrorResponse {
  return { error: { code, message } };
}
