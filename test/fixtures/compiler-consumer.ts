import {
  analyze,
  lower,
  type LowerOutput,
  type Manifest,
} from "mcpvibe/compiler";

export const api = { analyze, lower };
const input = {
  fileName: "example.mcp",
  source: 'server Demo { version "1"; transport stdio; defaultPolicy deny }',
};
export const lowered: LowerOutput = lower(input);
export const manifest: Manifest = analyze(input).manifest;
export const routes: string[] = manifest.resources.map((r) => r.uri);
