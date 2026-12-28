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

/** Source-level schema bindings, before inspect evaluates the schema documents. */
export interface Handler {
  readonly name: string;
  readonly symbol: string;
  readonly input: string;
  readonly output: string;
  readonly errors?: string;
  readonly capabilities: readonly string[];
  readonly secrets: readonly string[];
  readonly timeoutMs: number;
  readonly tier: "read" | "write" | "irreversible";
}

export interface Manifest {
  readonly server: {
    readonly name: string;
    readonly version: string;
    readonly transport: "http" | "stdio";
    readonly path?: string;
    readonly defaultPolicy: "deny";
  } | null;
  readonly policy: {
    readonly allow: readonly string[];
    readonly deny: readonly string[];
  };
  readonly egress: readonly string[];
  readonly secrets: ReadonlyArray<{
    readonly name: string;
    readonly hosts: readonly string[];
    readonly methods: readonly ("GET" | "POST")[];
    readonly header: string;
    readonly prefix: string;
  }>;
  readonly tools: ReadonlyArray<Handler & { readonly description: string }>;
  readonly resources: ReadonlyArray<Handler & { readonly uri: string }>;
  readonly prompts: ReadonlyArray<Handler & { readonly description: string }>;
}

/** Check diagnostics before consuming the manifest. */
export function analyze(input: {
  readonly source: string;
  readonly fileName?: string;
}): LowerOutput & { readonly manifest: Manifest };
