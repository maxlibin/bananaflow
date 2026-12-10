"use client";

import { AlertCircle } from "lucide-react";
import { Input } from "../ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { cn } from "../../lib/utils";
import {
  REGION_EDIT_ACTIONS,
  REGION_EDIT_PROMPT_MAX,
  type RegionEditAction,
} from "../../lib/region-edit";

export type RegionEditChoice = {
  action: RegionEditAction;
  prompt: string;
  resolution: string;
};

const ACTION_LABELS: Record<RegionEditAction, string> = {
  isolate: "Isolate",
  remove: "Remove",
  edit: "Edit",
};

const ACTION_HINTS: Record<RegionEditAction, string> = {
  isolate: "Cuts the marked object out onto a transparent background.",
  remove: "Erases the marked object and fills in the background.",
  edit: "Changes only the marked object.",
};

// Controls for the editor's AI tools tab: the user paints over an object with
// the brush, picks what to do here, then presses the brush's Apply button.
export function RegionEditBar(props: {
  choice: RegionEditChoice;
  onChange: (choice: RegionEditChoice) => void;
  resolutions: string[];
  credits: number | null;
  error: string | null;
}) {
  const { choice, onChange } = props;
  return (
    <div
      className="flex flex-wrap items-center gap-2 border-t border-border bg-muted/40 px-3 py-2 text-xs"
      data-testid="region-edit-bar"
    >
      <span className="font-medium">AI tools</span>
      <div className="flex rounded-md border border-border p-0.5">
        {REGION_EDIT_ACTIONS.map((action) => (
          <button
            key={action}
            type="button"
            onClick={() => onChange({ ...choice, action })}
            className={cn(
              "rounded px-2 py-1",
              choice.action === action ? "bg-primary text-primary-foreground" : "hover:bg-accent",
            )}
            data-testid={`region-edit-action-${action}`}
          >
            {ACTION_LABELS[action]}
          </button>
        ))}
      </div>
      {choice.action === "edit" && (
        <Input
          value={choice.prompt}
          onChange={(e) => onChange({ ...choice, prompt: e.target.value })}
          placeholder="Describe the change, e.g. make it a blue ceramic vase"
          maxLength={REGION_EDIT_PROMPT_MAX}
          className="h-7 min-w-[260px] flex-1 text-xs"
          data-testid="region-edit-prompt"
        />
      )}
      <Select
        value={choice.resolution}
        onValueChange={(resolution) => onChange({ ...choice, resolution })}
      >
        <SelectTrigger className="h-7 w-[72px] text-[11px]" data-testid="region-edit-resolution">
          <SelectValue />
        </SelectTrigger>
        <SelectContent className="z-[70]">
          {props.resolutions.map((option) => (
            <SelectItem key={option} value={option} className="text-xs">
              {option}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {props.credits !== null && (
        <span className="text-muted-foreground">{props.credits} cr</span>
      )}
      <span className="text-muted-foreground">
        {ACTION_HINTS[choice.action]} Open <b>AI tools</b>, paint over the object, then press Apply.
      </span>
      {props.error && (
        <span className="flex w-full items-center gap-1 text-destructive">
          <AlertCircle className="h-3 w-3" />
          {props.error}
        </span>
      )}
    </div>
  );
}
