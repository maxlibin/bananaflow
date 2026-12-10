import { NextResponse, type NextRequest } from "next/server";
import { runAdvancedOperation, type ProviderResult } from "../advanced-node-pipeline";
import type { AdvancedOpId } from "../advanced-ops";
import type { HostAdapter } from "../host/types";
import type { Provider } from "../providers/types";
import { buildReferenceImages } from "../reference-images";
import { runImageTaskToCompletion } from "../run-image-task";
import {
  REGION_EDIT_PROMPT_MAX,
  isRegionEditAction,
  regionEditBackground,
  regionEditPrompt,
  type RegionEditAction,
} from "../region-edit";

// Upscale, background removal and face consistency are prompt-engineered
// calls to an editing-capable image model. The model comes from the first
// host provider that declares one, so the same node works on every deployment.
// Layer decomposition uses a provider's dedicated layers model instead.

export class NoEditingProviderError extends Error {
  constructor() {
    super("No enabled provider offers an editing model");
    this.name = "NoEditingProviderError";
  }
}

export class NoRegionEditProviderError extends Error {
  constructor() {
    super("No enabled provider offers object editing");
    this.name = "NoRegionEditProviderError";
  }
}

export class InvalidMarkedImageError extends Error {
  constructor(reason: string) {
    super(`markedImage must be a JPEG or PNG data URL under 8 MB: ${reason}`);
    this.name = "InvalidMarkedImageError";
  }
}

export class NoLayersProviderError extends Error {
  constructor() {
    super("No enabled provider offers layer decomposition");
    this.name = "NoLayersProviderError";
  }
}

function pickEditingModel(host: HostAdapter): { provider: Provider; model: string } {
  for (const provider of host.providers.list) {
    if (provider.editingModel !== null && host.models.image[provider.editingModel]) {
      return { provider, model: provider.editingModel };
    }
  }
  throw new NoEditingProviderError();
}

async function runEditingModel(
  host: HostAdapter,
  input: {
    userId: string;
    prompt: string;
    referenceUrls: string[];
    settings: Record<string, unknown>;
    signal: AbortSignal;
  },
): Promise<ProviderResult> {
  const { provider, model } = pickEditingModel(host);
  const info = host.models.image[model];
  const secret = await host.keys.resolveProviderKey(input.userId, info.provider);
  const assets = await runImageTaskToCompletion({
    provider,
    task: {
      model,
      providerModel: info.providerModel,
      prompt: input.prompt,
      referenceImages: buildReferenceImages(host, input.referenceUrls),
      settings: input.settings,
      variants: 1,
      callBackUrl: null,
      secret,
      signal: input.signal,
    },
    pollIntervalMs: 5000,
    maxPolls: 60,
  });
  const first = assets[0];
  if (!first) throw new Error("Provider returned no image");
  return { buffer: first.bytes, contentType: first.contentType, ext: first.ext };
}

function pickLayersModel(host: HostAdapter): { provider: Provider; model: string } {
  for (const provider of host.providers.list) {
    if (provider.layersModel !== null) {
      return { provider, model: provider.layersModel };
    }
  }
  throw new NoLayersProviderError();
}

// One task returns every layer: the background first, then one transparent
// image per element, each at its original position.
async function runLayersModel(
  host: HostAdapter,
  input: {
    userId: string;
    imageUrl: string;
    prompt: string;
    resolution: string | undefined;
    signal: AbortSignal;
  },
): Promise<ProviderResult[]> {
  const { provider, model } = pickLayersModel(host);
  const secret = await host.keys.resolveProviderKey(input.userId, provider.info.id);
  const assets = await runImageTaskToCompletion({
    provider,
    task: {
      model,
      providerModel: model,
      prompt: input.prompt,
      referenceImages: buildReferenceImages(host, [input.imageUrl]),
      settings: input.resolution === undefined ? {} : { imageResolution: input.resolution },
      variants: 1,
      callBackUrl: null,
      secret,
      signal: input.signal,
    },
    // 250s of polling leaves time to download and store every layer inside
    // the routes' 300s maxDuration.
    pollIntervalMs: 5000,
    maxPolls: 50,
  });
  return assets.map((asset) => ({
    buffer: asset.bytes,
    contentType: asset.contentType,
    ext: asset.ext,
  }));
}

const MARKED_IMAGE_MAX_BYTES = 8 * 1024 * 1024;

function decodeMarkedImage(dataUrl: string): { bytes: Buffer; contentType: string; ext: string } {
  const match = /^data:(image\/(?:jpeg|png));base64,(.+)$/.exec(dataUrl);
  if (!match) throw new InvalidMarkedImageError("not a base64 image/jpeg or image/png data URL");
  const bytes = Buffer.from(match[2], "base64");
  if (bytes.byteLength > MARKED_IMAGE_MAX_BYTES) {
    throw new InvalidMarkedImageError(`${bytes.byteLength} bytes`);
  }
  return { bytes, contentType: match[1], ext: match[1] === "image/png" ? "png" : "jpg" };
}

function pickRegionEditModel(host: HostAdapter): { provider: Provider; model: string } {
  for (const provider of host.providers.list) {
    if (provider.regionEditModel !== null) {
      return { provider, model: provider.regionEditModel };
    }
  }
  throw new NoRegionEditProviderError();
}

// The marked copy is a throwaway reference for the provider, stored only so
// URL-taking providers can read it.
async function runRegionEditModel(
  host: HostAdapter,
  input: {
    userId: string;
    imageUrl: string;
    markedImage: { bytes: Buffer; contentType: string; ext: string };
    action: RegionEditAction;
    instruction: string;
    resolution: string | undefined;
    signal: AbortSignal;
  },
): Promise<ProviderResult[]> {
  const { provider, model } = pickRegionEditModel(host);
  const secret = await host.keys.resolveProviderKey(input.userId, provider.info.id);
  const marked = await host.storage.uploadAsset({
    key: `${input.userId}/marks/mark-${Date.now()}.${input.markedImage.ext}`,
    body: input.markedImage.bytes,
    contentType: input.markedImage.contentType,
  });
  const assets = await runImageTaskToCompletion({
    provider,
    task: {
      model,
      providerModel: model,
      prompt: regionEditPrompt(input.action, input.instruction),
      referenceImages: buildReferenceImages(host, [input.imageUrl, marked.url]),
      settings: {
        aspectRatio: "auto",
        background: regionEditBackground(input.action),
        ...(input.resolution === undefined ? {} : { imageResolution: input.resolution }),
      },
      variants: 1,
      callBackUrl: null,
      secret,
      signal: input.signal,
    },
    // 220s of polling leaves time for the upload, download and store inside
    // the route's 300s maxDuration.
    pollIntervalMs: 4000,
    maxPolls: 55,
  });
  const first = assets[0];
  if (!first) throw new Error("Provider returned no image");
  return [{ buffer: first.bytes, contentType: first.contentType, ext: first.ext }];
}

export function createRegionEditRoute(host: HostAdapter) {
  async function POST(request: NextRequest) {
    const body = (await request.clone().json()) as {
      imageUrl?: string;
      markedImage?: string;
      action?: string;
      prompt?: string;
      resolution?: string;
    };
    if (!body.imageUrl || !body.markedImage) {
      return NextResponse.json(
        { success: false, error: "imageUrl and markedImage are required" },
        { status: 400 },
      );
    }
    if (!isRegionEditAction(body.action)) {
      return NextResponse.json(
        { success: false, error: "action must be isolate, remove or edit" },
        { status: 400 },
      );
    }
    const instruction = typeof body.prompt === "string" ? body.prompt.trim() : "";
    if (body.action === "edit" && !instruction) {
      return NextResponse.json(
        { success: false, error: "Describe the change for the marked object" },
        { status: 400 },
      );
    }
    if (instruction.length > REGION_EDIT_PROMPT_MAX) {
      return NextResponse.json(
        { success: false, error: `prompt is longer than ${REGION_EDIT_PROMPT_MAX} characters` },
        { status: 400 },
      );
    }
    let markedImage: ReturnType<typeof decodeMarkedImage>;
    try {
      markedImage = decodeMarkedImage(body.markedImage);
    } catch (error) {
      if (!(error instanceof InvalidMarkedImageError)) throw error;
      return NextResponse.json({ success: false, error: error.message }, { status: 400 });
    }
    const imageUrl = body.imageUrl;
    const action = body.action;
    const resolution = typeof body.resolution === "string" ? body.resolution : undefined;

    return runAdvancedOperation(host, {
      request,
      op: "region_edit",
      feature: "IMAGE_GENERATION",
      fileNameBase: `object-${action}`,
      resolution,
      extraUsageMetadata: { action, sourceUrl: imageUrl.slice(0, 200), resolution: resolution ?? "default" },
      callProvider: ({ signal, userId }) =>
        runRegionEditModel(host, {
          userId,
          imageUrl,
          markedImage,
          action,
          instruction,
          resolution,
          signal,
        }),
    });
  }

  return { POST };
}

export function createUpscaleRoute(host: HostAdapter) {
  async function POST(request: NextRequest) {
    const body = (await request.clone().json()) as { imageUrl?: string; factor?: 2 | 4 };
    const factor: 2 | 4 = body.factor === 4 ? 4 : 2;
    const op: AdvancedOpId = factor === 4 ? "upscale_4x" : "upscale_2x";

    if (!body.imageUrl) {
      return NextResponse.json({ success: false, error: "imageUrl is required" }, { status: 400 });
    }
    const imageUrl = body.imageUrl;

    return runAdvancedOperation(host, {
      request,
      op,
      feature: "IMAGE_UPSCALE",
      fileNameBase: `upscaled-${factor}x`,
      extraUsageMetadata: { factor, sourceUrl: imageUrl.slice(0, 200) },
      resolution: undefined,
      callProvider: async ({ signal, userId }) => [
        await runEditingModel(host, {
          userId,
          prompt: `Upscale this image to ${factor}x resolution. Preserve all details, sharpness, and colors. Do not change composition.`,
          referenceUrls: [imageUrl],
          settings: { aspectRatio: "auto" },
          signal,
        }),
      ],
    });
  }

  return { POST };
}

export function createRemoveBgRoute(host: HostAdapter) {
  async function POST(request: NextRequest) {
    const body = (await request.clone().json()) as { imageUrl?: string };
    if (!body.imageUrl) {
      return NextResponse.json({ success: false, error: "imageUrl is required" }, { status: 400 });
    }
    const imageUrl = body.imageUrl;

    return runAdvancedOperation(host, {
      request,
      op: "remove_bg",
      feature: "BACKGROUND_REMOVAL",
      fileNameBase: "removed-bg",
      extraUsageMetadata: { sourceUrl: imageUrl.slice(0, 200) },
      resolution: undefined,
      callProvider: async ({ signal, userId }) => [
        await runEditingModel(host, {
          userId,
          prompt:
            "Remove the background of this image completely. Output a transparent PNG with only the main subject, cleanly cut out along the edges.",
          referenceUrls: [imageUrl],
          settings: { aspectRatio: "auto", outputFormat: "png" },
          signal,
        }),
      ],
    });
  }

  return { POST };
}

export function createLayersRoute(host: HostAdapter) {
  async function POST(request: NextRequest) {
    const body = (await request.clone().json()) as {
      imageUrl?: string;
      prompt?: string;
      resolution?: string;
    };
    if (!body.imageUrl) {
      return NextResponse.json({ success: false, error: "imageUrl is required" }, { status: 400 });
    }
    const imageUrl = body.imageUrl;
    const prompt = typeof body.prompt === "string" ? body.prompt.trim() : "";
    const resolution = typeof body.resolution === "string" ? body.resolution : undefined;

    return runAdvancedOperation(host, {
      request,
      op: "layer_decomposition",
      feature: "IMAGE_GENERATION",
      fileNameBase: "layer",
      resolution,
      extraUsageMetadata: { sourceUrl: imageUrl.slice(0, 200), resolution: resolution ?? "default" },
      callProvider: ({ signal, userId }) =>
        runLayersModel(host, { userId, imageUrl, prompt, resolution, signal }),
    });
  }

  return { POST };
}

export function createFaceConsistencyRoute(host: HostAdapter) {
  async function POST(request: NextRequest) {
    const body = (await request.clone().json()) as {
      prompt?: string;
      referenceImageUrl?: string;
      aspectRatio?: string;
    };

    if (!body.prompt) {
      return NextResponse.json({ success: false, error: "prompt is required" }, { status: 400 });
    }
    if (!body.referenceImageUrl) {
      return NextResponse.json(
        { success: false, error: "referenceImageUrl is required" },
        { status: 400 },
      );
    }
    const prompt = body.prompt;
    const referenceImageUrl = body.referenceImageUrl;
    const aspectRatio = body.aspectRatio ?? "auto";

    return runAdvancedOperation(host, {
      request,
      op: "face_consistency",
      feature: "FACE_CONSISTENCY",
      fileNameBase: "face-consistent",
      extraUsageMetadata: { referenceUrl: referenceImageUrl.slice(0, 200) },
      resolution: undefined,
      callProvider: async ({ signal, userId }) => [
        await runEditingModel(host, {
          userId,
          prompt: `Keep the same face, identity, and distinguishing features as the reference image. Scene: ${prompt}`,
          referenceUrls: [referenceImageUrl],
          settings: { aspectRatio },
          signal,
        }),
      ],
    });
  }

  return { POST };
}
