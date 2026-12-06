import * as Schema from "effect/Schema";
import * as Representation from "effect/SchemaRepresentation";

// This module runs in its own QuickJS context. It imports neither the guest
// program nor a host callback. The published manifest fixes the wire contract.
export function accepts(wire, value) {
  try {
    if (wire.type === "object") {
      if (value === null || typeof value !== "object" || Array.isArray(value))
        return false;
      if (
        wire.additionalProperties === false &&
        Object.keys(value).some((k) => !Object.hasOwn(wire.properties ?? {}, k))
      )
        return false;
    }
    const { $defs: definitions = {}, ...schema } = wire;
    const codec = Representation.fromJsonSchemaDocument(
      { dialect: "draft-2020-12", schema, definitions },
      { patterns: "apply" },
    );
    Schema.decodeUnknownSync(codec)(value, { onExcessProperty: "error" });
    return true;
  } catch {
    return false;
  }
}
