export {
  MAX_BLOCKS, MAX_CHILDREN, MAX_DEPTH, MAX_SOURCE_CHARACTERS,
  createRegistry, defaultRegistry, parseDocument,
  createCapabilityManifest, createMcpCapabilityText,
} from "./registry.ts";
export { builtInDefinitions } from "./builtins.ts";
export type {
  ValueSchema, ObjectSchema, ComponentCategory, ComponentDefinition,
  ComponentRegistry, DocumentBlock, XingyuDocument, CapabilityManifest, ParseResult,
} from "./types.ts";
