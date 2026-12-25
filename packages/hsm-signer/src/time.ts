export function nowISO8601(): string {
  return new Date().toISOString().replace(/\.(\d{3})Z$/, ".$1000Z");
}
