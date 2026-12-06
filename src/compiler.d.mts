export interface LowerInput {
  readonly fileName: string;
  readonly source: string;
}
export interface Position {
  readonly line: number;
  readonly column: number;
  readonly length: number;
}
export interface LowerDiagnostic {
  readonly line: number;
  readonly column?: number;
  readonly endLine?: number;
  readonly endColumn?: number;
  readonly message: string;
  readonly code?: string;
}
export interface LowerOutput {
  readonly code: string;
  readonly diagnostics: ReadonlyArray<LowerDiagnostic>;
  readonly segments: ReadonlyArray<{
    readonly lowered: Position;
    readonly source: Position;
  }>;
}
export function lower(input: LowerInput): LowerOutput;
