/**
 * D21：极简工具 schema 与执行前校验。
 *
 * PI 源码对照：PI 用 TypeBox（Type.Object）定义参数 schema；本项目零运行时依赖，
 * 手写一个覆盖 string/number/boolean/object/array 的最小子集，取舍记录在当天文档。
 * 校验在工具 execute 之前发生，非法参数不会进入工具实现。
 */

export type SchemaType = "string" | "number" | "boolean" | "object" | "array";

export interface PropertySchema {
  type: SchemaType;
  description?: string;
  enum?: readonly (string | number | boolean)[];
  /** object/array 元素类型，array 用 items，object 递归 properties。 */
  properties?: Record<string, PropertySchema>;
  required?: readonly string[];
  items?: PropertySchema;
}

export interface ToolSchema {
  type: "object";
  properties: Record<string, PropertySchema>;
  required?: readonly string[];
  /** 是否拒绝未在 properties 声明的参数，默认拒绝（与 PI 协议未知字段策略一致）。 */
  additionalProperties?: boolean;
}

export type ValidationResult =
  | { ok: true }
  | { ok: false; errors: string[] };

function typeOf(value: unknown): SchemaType | "null" {
  if (Array.isArray(value)) {
    return "array";
  }
  if (value === null) {
    return "null";
  }
  return typeof value as SchemaType;
}

function validateProperty(
  name: string,
  schema: PropertySchema,
  value: unknown,
  errors: string[],
): void {
  const actual = typeOf(value);
  if (actual !== schema.type) {
    errors.push(`${name}: expected ${schema.type}, got ${actual}`);
    return;
  }

  if (
    schema.enum !== undefined &&
    !schema.enum.some((allowed) => allowed === value)
  ) {
    errors.push(`${name}: value not in enum ${schema.enum.join("|")}`);
  }

  if (schema.type === "object" && schema.properties) {
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!(key in record)) {
        errors.push(`${name}.${key}: missing required property`);
      }
    }
    for (const [key, child] of Object.entries(schema.properties)) {
      if (key in record) {
        validateProperty(`${name}.${key}`, child, record[key], errors);
      }
    }
  }

  if (schema.type === "array" && schema.items) {
    for (const [index, item] of (value as unknown[]).entries()) {
      validateProperty(`${name}[${index}]`, schema.items, item, errors);
    }
  }
}

export function validateToolArguments(
  schema: ToolSchema,
  args: Record<string, unknown>,
): ValidationResult {
  const errors: string[] = [];
  const allowed = new Set(Object.keys(schema.properties));
  const allowAdditional = schema.additionalProperties ?? false;

  for (const key of Object.keys(args)) {
    if (!allowed.has(key)) {
      if (!allowAdditional) {
        errors.push(`${key}: unknown property`);
      }
    }
  }
  for (const key of schema.required ?? []) {
    if (!(key in args)) {
      errors.push(`${key}: missing required property`);
    }
  }
  for (const [key, property] of Object.entries(schema.properties)) {
    if (key in args) {
      validateProperty(key, property, args[key], errors);
    }
  }

  return errors.length === 0 ? { ok: true } : { ok: false, errors };
}
