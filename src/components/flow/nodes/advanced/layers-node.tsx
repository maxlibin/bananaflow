"use client";

import { memo } from "react";
import { Layers } from "lucide-react";
import NextImage from "next/image";
import { useReactFlow } from "@xyflow/react";
import { useBoardStore } from "../../../../stores/board-store";
import { useCanvasHost } from "../../../canvas-host/context";
import { useReadOnly } from "../../readonly-context";
import { Textarea } from "../../../ui/textarea";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../../ui/select";
import type { AdvancedOperationResult } from "../../../../lib/advanced-node-pipeline";
import AdvancedOperationNode from "./advanced-operation-node";

interface LayersNodeProps {
  id: string;
  data: {
    label?: string;
    prompt?: string;
    resolution?: string;
    // Background first, then one transparent layer per element.
    layers?: AdvancedOperationResult[];
    // The layer downstream nodes receive, as resultUrl.
    selectedLayer?: number;
    resultUrl?: string;
    resultBlobPath?: string;
    // Total bytes of all layers, replaced as a whole on the next run.
    resultSize?: number;
    onDelete?: (nodeId: string) => void;
    onCreateNode?: (nodeType: string) => void;
  };
  isConnectable?: boolean;
  selected?: boolean;
}

// Checkerboard behind each layer so transparent areas read as transparent.
const CHECKERBOARD =
  "repeating-conic-gradient(#d4d4d8 0% 25%, #ffffff 0% 50%) 50% / 12px 12px";

function layerLabel(index: number): string {
  return index === 0 ? "Background" : `Layer ${index}`;
}

function selectLayer(layers: AdvancedOperationResult[], index: number) {
  return {
    selectedLayer: index,
    resultUrl: layers[index].url,
    resultBlobPath: layers[index].blobPath,
  };
}

const LayersNode = memo(({ id, data, isConnectable, selected }: LayersNodeProps) => {
  const { updateNodeData } = useReactFlow();
  const { isReadOnly } = useReadOnly();
  const canvasHost = useCanvasHost();
  const resolutions = canvasHost.models.layerResolutions ?? [];
  const resolution = data.resolution ?? resolutions[0];
  const layers = data.layers ?? [];
  const selectedLayer = data.selectedLayer ?? 0;

  const edges = useBoardStore((state) => state.edges);
  const nodes = useBoardStore((state) => state.nodes);
  const incomingEdge = edges.find((e) => e.target === id);
  const sourceNode = incomingEdge
    ? nodes.find((n) => n.id === incomingEdge.source)
    : undefined;
  const sourceData = sourceNode?.data as
    | { imageUrl?: string; resultUrl?: string }
    | undefined;
  const imageUrl = sourceData?.imageUrl ?? sourceData?.resultUrl;

  return (
    <AdvancedOperationNode
      id={id}
      selected={selected}
      isConnectable={isConnectable}
      label="Split into Layers"
      nodeType="layersNode"
      icon={<Layers className="h-4 w-4" />}
      op="layer_decomposition"
      feature="IMAGE_GENERATION"
      apiPath="/api/split-layers"
      resultUrl={data.resultUrl}
      resultBlobPath={data.resultBlobPath}
      resultSize={data.resultSize}
      onDelete={data.onDelete}
      onCreateNode={data.onCreateNode}
      resolution={resolution}
      costUnit="layer"
      validationError={imageUrl ? null : "Connect an image."}
      buildPayload={() => {
        if (!imageUrl) return null;
        return { imageUrl, prompt: data.prompt ?? "", resolution };
      }}
      toNodeData={(results) => ({
        layers: results,
        ...selectLayer(results, 0),
        resultSize: results.reduce((total, result) => total + result.sizeBytes, 0),
      })}
      renderSettings={() => (
        <div className="space-y-2">
          <Textarea
            value={data.prompt ?? ""}
            onChange={(e) => updateNodeData(id, { prompt: e.target.value })}
            placeholder="What to separate (optional), e.g. the person, the logo and the headline"
            maxLength={2000}
            disabled={isReadOnly}
            className="nodrag min-h-[56px] text-xs"
            data-testid="layers-prompt"
          />
          <div className="flex items-center gap-2">
            <span className="text-[10px] text-muted-foreground">Resolution</span>
            <Select
              value={resolution}
              onValueChange={(value) => updateNodeData(id, { resolution: value })}
              disabled={isReadOnly}
            >
              <SelectTrigger className="h-7 text-[11px]" data-testid="layers-resolution-select">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {resolutions.map((option) => (
                  <SelectItem key={option} value={option} className="text-xs">
                    {option}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      )}
      renderResult={() =>
        layers.length > 0 && (
          <div className="space-y-1">
            <p className="text-[10px] text-muted-foreground">
              {layers.length} files. Click one to send it to the next node.
            </p>
            <div className="grid grid-cols-3 gap-1.5">
              {layers.map((layer, index) => (
                <button
                  key={layer.blobPath}
                  type="button"
                  onClick={() => updateNodeData(id, selectLayer(layers, index))}
                  className={`nodrag overflow-hidden rounded border text-left ${
                    index === selectedLayer ? "ring-2 ring-primary" : ""
                  }`}
                  title={layerLabel(index)}
                  data-testid={`layers-result-${index}`}
                >
                  <div style={{ background: CHECKERBOARD }}>
                    <NextImage
                      src={layer.url}
                      alt={layerLabel(index)}
                      width={90}
                      height={90}
                      className="aspect-square w-full object-contain"
                    />
                  </div>
                  <span className="block truncate px-1 py-0.5 text-[9px]">
                    {layerLabel(index)}
                  </span>
                </button>
              ))}
            </div>
          </div>
        )
      }
    />
  );
});

LayersNode.displayName = "LayersNode";
export default LayersNode;
