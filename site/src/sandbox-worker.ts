let channels = 0

export function workerModule(code: string): { url: string; channel: string } {
  channels++

  const channel = `rooklang-sandbox-${channels}`
  const worker = workerConsole(channel) + code

  return { url: URL.createObjectURL(new Blob([worker], { type: 'text/javascript' })), channel }
}

/** The `console` of the worker module: its lines go to the channel, formatted as by show(). */
function workerConsole(channel: string): string {
  return `const console = (() => {
    const output = new BroadcastChannel(${JSON.stringify(channel)});
    const bigints = (key, value) => (typeof value === "bigint" ? \`\${value}n\` : value);
    const show = (value) =>
        typeof value === "string"
            ? value
            : value instanceof Error ? String(value)
            : typeof value === "bigint" ? \`\${value}n\` : JSON.stringify(value, bigints);
    const log = (...values) => output.postMessage(values.map(show).join(" "));
    return { log, info: log, warn: log, error: log };
})();
`
}
