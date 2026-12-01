export function parseArgs(argv) {
  const [command, ...tokens] = argv;
  const options = {};

  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index];
    if (!token.startsWith("--")) {
      throw new Error(`Unexpected argument: ${token}`);
    }

    const name = token.slice(2);
    const next = tokens[index + 1];
    if (!next || next.startsWith("--")) {
      options[name] = true;
    } else {
      options[name] = next;
      index += 1;
    }
  }

  return { command, options };
}

export function requireOption(options, name) {
  const value = options[name];
  if (value === undefined || value === true || value === "") {
    throw new Error(`Missing required option --${name}`);
  }
  return value;
}

export function integerOption(options, name, fallback) {
  if (options[name] === undefined) return fallback;
  const value = Number.parseInt(options[name], 10);
  if (!Number.isInteger(value) || value < 1) {
    throw new Error(`--${name} must be a positive integer`);
  }
  return value;
}

export function booleanOption(options, name) {
  return options[name] === true || options[name] === "true";
}
