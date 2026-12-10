// Isolate, remove or edit one object the user marked with the brush in the
// image editor. The provider gets the clean image first and a copy with the
// object painted red second (the visual-markup method from Google's Nano
// Banana docs), plus one of these instructions.

export const REGION_EDIT_ACTIONS = ["isolate", "remove", "edit"] as const;
export type RegionEditAction = (typeof REGION_EDIT_ACTIONS)[number];

export const REGION_EDIT_PROMPT_MAX = 2000;

const MARKING =
  "Image 2 is a copy of image 1 where the user painted a red mark over one object.";
const NO_MARK = "The result must not contain any red marking.";

export function isRegionEditAction(value: unknown): value is RegionEditAction {
  return typeof value === "string" && (REGION_EDIT_ACTIONS as readonly string[]).includes(value);
}

export function regionEditPrompt(action: RegionEditAction, instruction: string): string {
  switch (action) {
    case "isolate":
      return `${MARKING} Extract only that marked object from image 1 onto a transparent background. Keep the object exactly as it appears in image 1, complete and unchanged. ${NO_MARK}`;
    case "remove":
      return `${MARKING} Remove only that marked object from image 1 and fill the area naturally so it looks like it was never there. Keep everything else exactly the same: framing, lighting and every other object. ${NO_MARK}`;
    case "edit":
      return `${MARKING} In image 1, change only that marked object: ${instruction}. Keep everything else exactly the same: framing, lighting and every other object. ${NO_MARK}`;
  }
}

export function regionEditBackground(action: RegionEditAction): "transparent" | "auto" {
  return action === "isolate" ? "transparent" : "auto";
}
