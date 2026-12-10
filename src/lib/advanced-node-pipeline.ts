import { NextRequest, NextResponse } from "next/server";
import { adjustBoardStorage } from "./board-storage";
import { createDebugLogger, isAbortError } from "./generation-utils";
import { denialResponse } from "./host/denial-response";
import { ProviderKeyMissingError } from "./host/errors";
import type { AdvancedOpId } from "./advanced-ops";
import type { HostAdapter } from "./host/types";

const DEBUG = process.env.DEBUG_ADVANCED_OPS === "true";
const { debugLog } = createDebugLogger(DEBUG);

export type AdvancedOpFeature =
  | "IMAGE_UPSCALE"
  | "BACKGROUND_REMOVAL"
  | "FACE_CONSISTENCY"
  | "IMAGE_GENERATION";

export type ProviderResult = {
  buffer: Buffer;
  contentType: string;
  ext: string;
};

export type ProviderCall = (input: {
  signal: AbortSignal;
  requestId: string;
  userId: string;
}) => Promise<ProviderResult[]>;

export interface AdvancedOperationConfig {
  request: NextRequest;
  op: AdvancedOpId;
  feature: AdvancedOpFeature;
  callProvider: ProviderCall;
  // Output resolution tier passed to the host for pricing, if the op has one.
  resolution: string | undefined;
  fileNameBase: string;
  extraUsageMetadata: Record<string, string | number>;
}

export type AdvancedOperationResult = {
  url: string;
  blobPath: string;
  sizeBytes: number;
};

export interface AdvancedOperationSuccess {
  success: true;
  results: AdvancedOperationResult[];
  storageUsed?: number;
}

type BodyShape = {
  boardId?: string;
  previousBlobPath?: string;
  // Total bytes of the files this run replaces.
  previousSize?: number;
};

export async function parseAdvancedBody(request: NextRequest) {
  const body = (await request.json()) as BodyShape & Record<string, unknown>;
  return body;
}

export async function runAdvancedOperation(
  host: HostAdapter,
  config: AdvancedOperationConfig,
) {
  const requestId = `${config.op}_${crypto.randomUUID()}`;
  const { request, op, feature, callProvider, fileNameBase } = config;

  try {
    if (request.signal.aborted) {
      return NextResponse.json(
        { success: false, error: "Operation canceled", cancelled: true },
        { status: 499 }
      );
    }

    const userId = await host.auth.getUserId();
    if (!userId) {
      return NextResponse.json(
        { success: false, error: "Authentication required" },
        { status: 401 }
      );
    }

    const body = await parseAdvancedBody(request);
    const boardId = typeof body.boardId === "string" ? body.boardId : undefined;
    if (!boardId) {
      return NextResponse.json(
        { success: false, error: "boardId is required" },
        { status: 400 }
      );
    }

    const decision = await host.policy.beforeGenerate({
      kind: "advanced",
      userId,
      requestId,
      op,
      feature,
      resolution: config.resolution,
    });
    if (!decision.ok) {
      return denialResponse(decision);
    }

    // Every exit after the reservation settles it: completed below, or a
    // failed outcome (refund) from the finally block.
    const reservedMicro = decision.reservedMicro;
    let completed = false;
    try {
      debugLog(`[${op}][start]`, { requestId, userId });

      let outputs: ProviderResult[];
      try {
        outputs = await callProvider({ signal: request.signal, requestId, userId });
      } catch (error) {
        if (!(error instanceof ProviderKeyMissingError)) throw error;
        console.error(`[${op}][config] provider key missing`, {
          requestId,
          provider: error.provider,
          message: error.message,
        });
        return NextResponse.json(
          { success: false, error: error.hint, code: "provider_key_missing" },
          { status: 500 }
        );
      }

      if (outputs.length === 0) {
        throw new Error(`${op} returned no files`);
      }
      const size = outputs.reduce((total, output) => total + output.buffer.byteLength, 0);
      const previousSize = Number.isFinite(body.previousSize)
        ? Number(body.previousSize)
        : 0;
      const deltaBytes = size - previousSize;

      const storeDecision = await host.limits.canStore(userId, deltaBytes);
      if (!storeDecision.ok) {
        return denialResponse(storeDecision);
      }

      const stamp = Date.now();
      const results: AdvancedOperationResult[] = [];
      for (const [index, output] of outputs.entries()) {
        const suffix = outputs.length > 1 ? `-${index + 1}` : "";
        const blob = await host.storage.uploadAsset({
          key: `${userId}/${fileNameBase}-${stamp}${suffix}.${output.ext}`,
          body: output.buffer,
          contentType: output.contentType,
        });
        results.push({
          url: blob.url,
          blobPath: blob.pathname ?? blob.url,
          sizeBytes: output.buffer.byteLength,
        });
      }

      let storageUsed: number | undefined;
      if (deltaBytes !== 0) {
        await host.limits.onStorageChanged({
          userId,
          boardId,
          deltaBytes,
          source: op,
          blobPath: results[0].blobPath,
          previousBlobPath:
            typeof body.previousBlobPath === "string" ? body.previousBlobPath : null,
          contentType: null,
        });
        try {
          storageUsed = await adjustBoardStorage(host.db, userId, boardId, deltaBytes);
        } catch (error) {
          console.error(`[${op}] adjustBoardStorage failed`, error);
        }
      } else {
        try {
          storageUsed = await adjustBoardStorage(host.db, userId, boardId, 0);
        } catch (error) {
          console.error(`[${op}] adjustBoardStorage read failed`, error);
        }
      }

      await host.policy.afterGenerate({
        kind: "advanced",
        status: "completed",
        userId,
        requestId,
        op,
        feature,
        boardId,
        blobPaths: results.map((result) => result.blobPath),
        resolution: config.resolution,
        reservedMicro,
        metadata: config.extraUsageMetadata,
      });
      completed = true;

      const payload: AdvancedOperationSuccess = {
        success: true,
        results,
        storageUsed,
      };

      return NextResponse.json(payload);
    } finally {
      if (!completed) {
        await host.policy.afterGenerate({
          kind: "advanced",
          status: "failed",
          userId,
          requestId,
          op,
          reservedMicro,
        });
      }
    }
  } catch (error) {
    if (isAbortError(error)) {
      return NextResponse.json(
        { success: false, error: "Operation canceled", cancelled: true },
        { status: 499 }
      );
    }

    console.error(`[${config.op}][exception]`, error);
    return NextResponse.json(
      {
        success: false,
        error: error instanceof Error ? error.message : "Unknown error",
      },
      { status: 500 }
    );
  }
}
