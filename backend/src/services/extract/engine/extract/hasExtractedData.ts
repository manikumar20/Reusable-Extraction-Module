import { isFilled } from "../cleaner/clean.js";
import type { ExtractedLine } from "./records.js";

export const NO_EXTRACTED_DATA_MESSAGE =
  "No data matched the selected template fields in this file.";

/** True when Claude returned at least one non-empty field value. */
export const hasExtractedData = (lines: ExtractedLine[] | null | undefined) => {
  if (!lines?.length) return false;
  for (const line of lines) {
    for (const value of Object.values(line.fields ?? {})) {
      if (isFilled(value)) return true;
    }
  }
  return false;
};
