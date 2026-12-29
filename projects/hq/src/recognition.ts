const key = (value: string) => value.toLowerCase().replace(/\s/g, "");

export function matches(member: { keys: string[] }, query: string) {
  const term = key(query);
  return member.keys.some((name) => key(name).includes(term));
}
