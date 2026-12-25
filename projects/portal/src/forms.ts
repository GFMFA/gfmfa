import { parse } from "yaml";

type Field = {
  kind: string;
  label: string;
  description: string;
  required: boolean;
  options: string[];
  mandatory: string[];
  multiple: boolean;
  value: string;
  placeholder: string;
};
export type Form = { name: string; fields: Field[]; labels: string[]; title: string; type: string };
export type TemplateDiagnostic = { file: string; reason: string };
export type TemplateCatalog = {
  forms: Form[];
  blank: boolean;
  diagnostics: TemplateDiagnostic[];
};

const KNOWN_FIELDS = new Set(["markdown", "input", "textarea", "checkboxes", "dropdown"]);

class TemplateError extends Error {}

function text(value: unknown, field: string) {
  if (typeof value !== "string") throw new TemplateError(`Invalid ${field}`);
  return value;
}

function parseOptions(kind: string, a: Record<string, unknown>) {
  const options: string[] = [];
  const mandatory: string[] = [];
  if (kind !== "dropdown" && kind !== "checkboxes") return { options, mandatory };
  if (!Array.isArray(a.options) || !a.options.length) {
    throw new TemplateError("Missing field options");
  }
  for (const option of a.options) {
    if (kind === "dropdown") {
      options.push(text(option, "option"));
      continue;
    }
    if (!option || typeof option !== "object") throw new TemplateError("Invalid option");
    const checkbox = option as { label?: unknown; required?: unknown };
    const label = text(checkbox.label, "option label");
    options.push(label);
    if (checkbox.required === true) mandatory.push(label);
  }
  return { options, mandatory };
}

function parseField(item: unknown): Field {
  if (!item || typeof item !== "object") throw new TemplateError("Invalid field entry");
  const entry = item as {
    type?: unknown;
    attributes?: unknown;
    validations?: { required?: unknown };
  };
  const kind = typeof entry.type === "string" ? entry.type : "";
  if (!KNOWN_FIELDS.has(kind)) throw new TemplateError("Unsupported field type");
  if (!entry.attributes || typeof entry.attributes !== "object") {
    throw new TemplateError("Missing field attributes");
  }
  const a = entry.attributes as Record<string, unknown>;
  const { options, mandatory } = parseOptions(kind, a);
  return {
    kind,
    label: kind === "markdown" ? text(a.value, "markdown value") : text(a.label, "field label"),
    description: text(a.description ?? "", "description"),
    required: entry.validations?.required === true,
    options,
    mandatory,
    multiple: kind === "checkboxes" || a.multiple === true,
    value: text(a.value ?? "", "default value"),
    placeholder: text(a.placeholder ?? "", "placeholder"),
  };
}

function parseTemplateDetailed(source: string): Form {
  let data: unknown;
  try {
    data = parse(source, { maxAliasCount: 0 });
  } catch {
    throw new TemplateError("Invalid YAML syntax");
  }
  if (!data || typeof data !== "object") throw new TemplateError("Expected YAML object");
  const doc = data as Record<string, unknown>;
  if (!Array.isArray(doc.body)) throw new TemplateError("Missing body field list");
  const fields = doc.body.map(parseField);
  if (!fields.some((f) => f.kind !== "markdown")) {
    throw new TemplateError("No interactive fields");
  }
  const rawLabels = doc.labels ?? [];
  if (!Array.isArray(rawLabels)) throw new TemplateError("Invalid labels list");
  return {
    name: text(doc.name, "template name"),
    fields,
    labels: rawLabels.map((l) => text(l, "label")),
    title: text(doc.title ?? "", "title"),
    type: text(doc.type ?? "Task", "type"),
  };
}

export function template(source: string): Form | null {
  try {
    return parseTemplateDetailed(source);
  } catch {
    return null;
  }
}

export function parseTemplates(
  files: readonly { name: string; source: string }[],
): TemplateCatalog {
  const forms: Form[] = [];
  const diagnostics: TemplateDiagnostic[] = [];
  let blank = true;

  for (const file of files) {
    if (/^config\.ya?ml$/i.test(file.name)) {
      try {
        const config = parse(file.source, { maxAliasCount: 0 });
        if (config !== null && typeof config !== "object") {
          throw new TemplateError("Invalid config object");
        }
        blank =
          (config as { blank_issues_enabled?: unknown } | null)?.blank_issues_enabled !== false;
      } catch (error) {
        blank = true;
        diagnostics.push({
          file: file.name,
          reason: error instanceof TemplateError ? error.message : "Invalid YAML syntax",
        });
      }
      continue;
    }
    try {
      forms.push(parseTemplateDetailed(file.source));
    } catch (error) {
      diagnostics.push({
        file: file.name,
        reason: error instanceof TemplateError ? error.message : "Invalid template",
      });
    }
  }

  return { forms, blank: blank || !forms.length, diagnostics };
}

export function renderForm(form: Form, values: unknown[]) {
  const sections: string[] = [];
  for (const [i, f] of form.fields.entries()) {
    if (f.kind === "markdown") continue;
    const input = values[i] ?? "";
    const selected = Array.isArray(input)
      ? input.map((v) => text(v, "field value"))
      : [text(input, "field value")];
    const answers = selected.map((s) => s.trim()).filter(Boolean);
    if (
      (!f.multiple && answers.length > 1) ||
      (f.required && !answers.length) ||
      f.mandatory.some((o) => !answers.includes(o)) ||
      (f.options.length && answers.some((s) => !f.options.includes(s)))
    )
      throw Error(f.label);
    if (!answers.length) continue;
    const answer =
      f.kind === "checkboxes"
        ? f.options.map((o) => `- [${answers.includes(o) ? "x" : " "}] ${o}`).join("\n")
        : answers.join(", ");
    sections.push(`### ${f.label}\n\n${answer}`);
  }
  if (!sections.length) throw Error("Empty issue");
  return sections.join("\n\n");
}
