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
function optional(v: unknown) {
  return string(v ?? "");
}
function string(value: unknown) {
  if (typeof value !== "string") throw Error("Invalid field");
  return value;
}
export function template(source: string): Form | null {
  try {
    const data = parse(source, { maxAliasCount: 0 });
    const fields: Field[] = data.body.map(
      (item: {
        type: string;
        attributes: Record<string, unknown>;
        validations?: { required?: boolean };
      }) => {
        const kind = item.type;
        if (!["markdown", "input", "textarea", "checkboxes", "dropdown"].includes(kind))
          throw Error("Unknown field");
        const a = item.attributes;
        const options: string[] = [];
        const mandatory: string[] = [];
        if (kind === "dropdown" || kind === "checkboxes") {
          if (!Array.isArray(a.options) || !a.options.length) throw Error("Missing options");
          for (const option of a.options) {
            options.push(string(kind === "dropdown" ? option : option.label));
            if (option.required === true) mandatory.push(option.label);
          }
        }
        return {
          kind,
          label: kind === "markdown" ? string(a.value) : string(a.label),
          description: string(a.description ?? ""),
          required: item.validations?.required === true,
          options,
          mandatory,
          multiple: kind === "checkboxes" || a.multiple === true,
          value: string(a.value ?? ""),
          placeholder: optional(a.placeholder),
        };
      },
    );
    if (!fields.some((f) => f.kind !== "markdown")) return null;
    return {
      name: string(data.name),
      fields,
      labels: (data.labels ?? []).map(string),
      title: string(data.title ?? ""),
      type: string(data.type ?? "Task"),
    };
  } catch {
    return null;
  }
}
export function renderForm(form: Form, values: unknown[]) {
  const sections: string[] = [];
  for (const [i, f] of form.fields.entries()) {
    if (f.kind === "markdown") continue;
    const input = values[i] ?? "";
    const selected = Array.isArray(input) ? input.map(string) : [string(input)];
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
